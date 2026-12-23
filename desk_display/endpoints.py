"""Asking a language model at an address, whoever serves it.

Clank can think with Claude Code (voice.py) or with any model behind an HTTP
address (brain.py). This is the second one's way of speaking to it. Nearly
every server of models speaks one of three protocols, and each is here:

  openai      /chat/completions: OpenAI, Gemini, Mistral, DeepSeek, Groq,
              OpenRouter, and what a person runs at home (vLLM, Ollama,
              llama.cpp, LM Studio)
  responses   /responses: OpenAI's newer one, which some of its models need
  anthropic   /messages: Claude, and servers that speak as it does

A conversation is kept in one plain form, whichever is spoken, so that a
request can pass from one model to another in the middle of it:

  {"role": "user", "content": [block, ...]}
  {"role": "assistant", "text": "...", "calls": [{"id", "name", "arguments"}],
   "native": {"by": "...", "data": ...}}
  {"role": "tool", "results": [{"id", "name", "content": [block, ...], "error"}]}

where a block is {"type": "text", "text"} or {"type": "image", "media_type",
"data"}. `native` is what the model sent beside its words that it must be
given back as it was (its reasoning, signed or not); it goes only to the model
it came from.

A model with no tool calling of its own is told of the tools in words, and
writes its calls as text: `tool_calls = "text"`.
"""

import asyncio
import contextlib
import dataclasses
import functools
import json
import logging
import re
import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import ClassVar
from urllib.parse import urlsplit, urlunsplit

import httpx

PROTOCOLS = {"openai": "/chat/completions", "responses": "/responses", "anthropic": "/messages"}
TOOL_CALLS = ("native", "text")
ANTHROPIC_VERSION = "2023-06-01"
CONNECT_SECONDS = 15
# Tries at a request that failed before anything of an answer had come.
TRIES = 4
LONGEST_WAIT_SECONDS = 30
RETRY_STATUSES = {408, 409, 425, 429, 500, 502, 503, 504, 529}
MAX_ERROR_CHARS = 600
# How a server says that a conversation is too long for its model.
TOO_LONG = re.compile(
    r"context.{0,20}(length|window|size)|maximum context|too many (input )?tokens|too long"
    r"|exceeds? the (available|maximum|limit)|input.{0,20}exceeds|prompt.{0,20}(large|long)",
    re.IGNORECASE,
)

log = logging.getLogger("uvicorn.error")


# Compared as the one thing it is, not by its parts, so that it can be in a set.
@dataclass(frozen=True, eq=False)
class Endpoint:
    """A server of models, as [endpoints.<name>] in config.local.toml has it."""

    name: str
    # Up to and including the version ("https://api.openai.com/v1"); the
    # protocol's own path is added, unless it is already there.
    url: str
    protocol: str = "openai"
    # The model to use there when the endpoint is picked on a display.
    model: str = ""
    api_key: str = field(default="", repr=False)
    headers: dict[str, str] = field(default_factory=dict, repr=False)
    # Put into every request as it is: {temperature = 0.3}, {reasoning_effort = "low"}.
    extra: dict = field(default_factory=dict)
    # Whether its models can be shown a picture.
    sees: bool = True
    tool_calls: str = "native"
    # The model's reasoning comes first in its text, with only its end marked.
    thinks_first: bool = False
    # How much the model can hold, and the most it may write in one message.
    # The first is asked of the server if not set (`holds`); the second is
    # sent only if set, or where the protocol demands one.
    context_tokens: int = 0
    max_output_tokens: int = 0
    # False for a server at home with a certificate of its own making.
    check_certificate: bool = True
    # How long it may be silent: a model at home reads a long prompt slowly.
    timeout_seconds: float = 600

    @property
    def address(self) -> str:
        path = PROTOCOLS[self.protocol]
        parts = urlsplit(self.url)
        base = parts.path.rstrip("/")
        return urlunsplit(parts._replace(path=base if base.endswith(path) else base + path))

    def request_headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
        given = {name.lower() for name in self.headers}
        if self.protocol == "anthropic":
            headers["anthropic-version"] = ANTHROPIC_VERSION
            if self.api_key and "authorization" not in given:
                headers["x-api-key"] = self.api_key
                if not (urlsplit(self.url).hostname or "").endswith("anthropic.com"):
                    # Other servers that speak this protocol look for the key here.
                    headers["Authorization"] = f"Bearer {self.api_key}"
        elif self.api_key and not given & {"authorization", "api-key"}:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return {
            **{name: value for name, value in headers.items() if name.lower() not in given},
            **self.headers,
        }


def parse_endpoints(tables: dict) -> dict[str, Endpoint]:
    """The endpoints a person has listed. Raises ValueError, in words fit to
    show, for one that could not be used."""
    endpoints = {}
    known = set(Endpoint.__dataclass_fields__) - {"name"}
    for name, table in tables.items():
        where = f"[endpoints.{name}]"
        if not isinstance(table, dict) or not str(table.get("url", "")).startswith(
            ("http://", "https://")
        ):
            raise ValueError(f"{where} needs a url that starts with http:// or https://")
        if unknown := set(table) - known:
            raise ValueError(f"{where} has settings that are not known: {', '.join(unknown)}")
        endpoint = Endpoint(name=name, **table)
        if endpoint.protocol not in PROTOCOLS:
            raise ValueError(f"{where}: protocol is one of {', '.join(PROTOCOLS)}")
        if endpoint.tool_calls not in TOOL_CALLS:
            raise ValueError(f"{where}: tool_calls is one of {', '.join(TOOL_CALLS)}")
        endpoints[name] = endpoint
    return endpoints


class EndpointError(Exception):
    """A model could not be asked. The message is for the log and for whoever
    set the endpoint up; it never holds the key."""


class TooLong(EndpointError):
    """The conversation is more than the model can hold."""


def new_id() -> str:
    """An id for a tool call. Each protocol allows a different kind, and some
    servers are strict; nine letters and digits is right for all of them."""
    return secrets.token_hex(5)[:9]


def text_of(content: list[dict]) -> str:
    return "\n".join(block["text"] for block in content if block["type"] == "text")


def images_of(content: list[dict]) -> list[dict]:
    return [block for block in content if block["type"] == "image"]


def simpler(schema: object, definitions: dict | None = None) -> object:
    """A tool's input schema with what some servers cannot read made plain:
    references filled in, titles left out, and "this or null" said as "this"."""
    if isinstance(schema, list):
        return [simpler(item, definitions) for item in schema]
    if not isinstance(schema, dict):
        return schema
    if definitions is None:
        definitions = schema.get("$defs", {})
    if "$ref" in schema:
        name = str(schema["$ref"]).rsplit("/", 1)[-1]
        # One level at a time, without itself, so a type that holds itself ends.
        rest = {key: value for key, value in definitions.items() if key != name}
        return simpler(definitions.get(name, {"type": "object"}), rest)
    plain = {}
    for key, value in schema.items():
        if key in ("$defs", "$schema") or (key == "title" and isinstance(value, str)):
            continue
        if key == "properties" and isinstance(value, dict):
            plain[key] = {name: simpler(item, definitions) for name, item in value.items()}
        elif key == "default" and value is None:
            continue
        else:
            plain[key] = simpler(value, definitions) if key != "enum" else value
    choices = plain.get("anyOf")
    if isinstance(choices, list):
        real = [choice for choice in choices if choice.get("type") != "null"]
        if len(real) == 1:
            del plain["anyOf"]
            plain = {**real[0], **plain}
    return plain


class Sieve:
    """What of a model's text is for a person, as it arrives in pieces.

    Reasoning in <think> tags is dropped. A call written as text, in
    <tool_call> tags, is kept aside in `calls`: some models write them so,
    either because they were told to or because their server does not read
    them out as it should."""

    TAGS: ClassVar[dict[str, str]] = {
        "<think>": "</think>",
        "<thinking>": "</thinking>",
        "<tool_call>": "</tool_call>",
        # DeepSeek's own way, which it keeps to whatever it is told.
        "<｜DSML｜ calls>": "</｜DSML｜ calls>",
        "<｜DSML｜function_calls>": "</｜DSML｜function_calls>",
        "<｜DSML｜tool_calls>": "</｜DSML｜tool_calls>",
    }
    THINKING = ("<think>", "<thinking>")

    def __init__(self, thinks_first: bool = False) -> None:
        self.waiting = ""
        self.inside = "<think>" if thinks_first else ""
        self.calls: list[str] = []

    def take(self, piece: str) -> str:
        self.waiting += piece
        shown = ""
        while self.waiting:
            if self.inside:
                end = self.TAGS[self.inside]
                at = self.waiting.find(end)
                if at < 0:
                    return shown
                if self.inside not in self.THINKING:
                    self.calls.append(self.waiting[:at])
                self.waiting = self.waiting[at + len(end) :]
                self.inside = ""
                continue
            found = [(self.waiting.find(tag), tag) for tag in self.TAGS if tag in self.waiting]
            if found:
                at, tag = min(found)
                shown += self.waiting[:at]
                self.waiting = self.waiting[at + len(tag) :]
                self.inside = tag
                continue
            # The start of a tag may be the end of this piece.
            keep = next(
                (
                    size
                    for size in range(min(len(self.waiting), max(map(len, self.TAGS))), 0, -1)
                    if any(tag.startswith(self.waiting[-size:]) for tag in self.TAGS)
                ),
                0,
            )
            cut = len(self.waiting) - keep
            shown += self.waiting[:cut]
            self.waiting = self.waiting[cut:]
            break
        return shown

    def end(self) -> str:
        """What is left when there is no more to come."""
        left, self.waiting = self.waiting, ""
        if self.inside and self.inside not in self.THINKING:
            # Some models leave the last one open.
            self.calls.append(left)
            return ""
        return "" if self.inside else left


DSML_CALL = re.compile(r'<｜DSML｜ ?invoke name="([^"]+)">(.*?)</｜DSML｜ ?invoke>', re.DOTALL)
DSML_GIVEN = re.compile(
    r'<｜DSML｜ ?parameter name="([^"]+)"(?: string="(true|false)")?>(.*?)</｜DSML｜ ?parameter>',
    re.DOTALL,
)


def unwrapped(given: dict) -> object:
    """A written call's arguments, which may be under a name of their own,
    or under one twice, or beside the tool's name."""
    for _ in range(2):
        if len(given) != 1:
            break
        (key, inner), *_ = given.items()
        if key not in ("arguments", "parameters", "input"):
            break
        if not isinstance(inner, dict):
            return inner
        given = inner
    return given


def written_calls(texts: list[str]) -> list[dict]:
    """Tool calls that a model wrote as text: as JSON, or in the tags that
    some models use instead."""
    calls = []
    for text in texts:
        text = text.strip()
        if "DSML" in text:
            for name, inner in DSML_CALL.findall(text):
                given = {}
                for key, plain, value in DSML_GIVEN.findall(inner):
                    given[key] = value
                    if plain == "false":
                        with contextlib.suppress(ValueError):
                            given[key] = json.loads(value)
                calls.append(call_from(name, unwrapped(given)))
            continue
        try:
            found = json.loads(text)
        except ValueError:
            name = re.search(r"<function=([^>\s]+)>", text)
            if name is None:
                calls.append(call_from("", text))
                continue
            given = {}
            for key, value in re.findall(
                r"<parameter=([^>\s]+)>\n?(.*?)\n?</parameter>", text, re.DOTALL
            ):
                try:
                    given[key] = json.loads(value)
                except ValueError:
                    given[key] = value
            calls.append({"id": new_id(), "name": name[1], "arguments": given})
            continue
        for one in found if isinstance(found, list) else [found]:
            if isinstance(one, dict):
                rest = {key: value for key, value in one.items() if key != "name"}
                calls.append(call_from(str(one.get("name", "")), unwrapped(rest)))
    return calls


def call_from(name: str, given: object) -> dict:
    """A call, with its arguments read. Ones that cannot be read are kept as
    `unread`, for the model to be told."""
    call = {"id": new_id(), "name": name, "arguments": {}}
    if isinstance(given, str) and given.strip():
        try:
            given = json.loads(given)
        except ValueError:
            return {**call, "unread": given}
    if isinstance(given, dict):
        call["arguments"] = given
    elif given:
        call["unread"] = json.dumps(given)
    return call


# ---- the three protocols: a request's body, and its answer read ----


def image_url(block: dict) -> str:
    return f"data:{block['media_type']};base64,{block['data']}"


def native_data(message: dict, by: str) -> object:
    native = message.get("native") or {}
    return native.get("data") if native.get("by") == by else None


def openai_body(model: str, system: str, messages: list[dict], tools: list[dict], by: str) -> dict:
    sent: list[dict] = [{"role": "system", "content": system}] if system else []

    def pictures(content: list[dict]) -> list[dict]:
        return [
            {"type": "image_url", "image_url": {"url": image_url(block)}}
            for block in images_of(content)
        ]

    for message in messages:
        if message["role"] == "user":
            shown = pictures(message["content"])
            text = text_of(message["content"])
            sent.append(
                {
                    "role": "user",
                    "content": [{"type": "text", "text": text}, *shown] if shown else text,
                }
            )
        elif message["role"] == "assistant":
            native = native_data(message, by) or {}
            entry = {"role": "assistant", "content": message["text"], **native.get("message", {})}
            if message["calls"]:
                beside = native.get("calls", {})
                entry["content"] = message["text"] or None
                entry["tool_calls"] = [
                    {
                        "id": call["id"],
                        "type": "function",
                        "function": {
                            "name": call["name"],
                            "arguments": json.dumps(call["arguments"]),
                        },
                        **beside.get(call["id"], {}),
                    }
                    for call in message["calls"]
                ]
            sent.append(entry)
        else:
            shown = []
            for result in message["results"]:
                text = text_of(result["content"])
                found = pictures(result["content"])
                if found:
                    text = f"{text}\n(The picture follows.)".strip()
                    shown += [{"type": "text", "text": f"The picture {result['name']} gave:"}]
                    shown += found
                sent.append({"role": "tool", "tool_call_id": result["id"], "content": text})
            if shown:
                # A tool's result may only be text here, so pictures come after.
                sent.append({"role": "user", "content": shown})
    body = {"model": model, "messages": sent, "stream": True}
    if tools:
        body["tools"] = [
            {
                "type": "function",
                "function": {
                    "name": tool["name"],
                    "description": tool["description"],
                    "parameters": tool["schema"],
                },
            }
            for tool in tools
        ]
    return body


# What a model may send beside its words that has to be sent back to it.
REASONING_KEYS = ("reasoning_content", "reasoning", "reasoning_details")


async def openai_answer(events: AsyncIterator[dict]) -> AsyncIterator[tuple[str, object]]:
    calls: list[dict] = []
    at: dict[int, dict] = {}
    kept: dict[str, object] = {}
    stop = ""
    async for event in events:
        choice = next(iter(event.get("choices") or []), None)
        if choice is None:
            continue
        delta = choice.get("delta") or choice.get("message") or {}
        content = delta.get("content")
        if isinstance(content, list):  # Mistral's reasoning models: parts, thinking among them.
            content = "".join(
                part.get("text", "") for part in content if part.get("type", "text") == "text"
            )
        if content:
            yield "text", content
        for key in REASONING_KEYS:
            value = delta.get(key)
            if isinstance(value, str):
                kept[key] = str(kept.get(key, "")) + value
            elif isinstance(value, list):
                kept[key] = [*kept.get(key, []), *value]
        for piece in delta.get("tool_calls") or []:
            function = piece.get("function") or {}
            index = piece.get("index")
            index = len(calls) if index is None else index
            call = at.get(index)
            # Some servers send whole calls that all have the same index.
            if call is None or (
                piece.get("id") and piece["id"] != call["their_id"] and function.get("name")
            ):
                call = {"their_id": piece.get("id"), "name": "", "arguments": "", "beside": {}}
                calls.append(call)
                at[index] = call
            call["name"] += function.get("name") or ""
            given = function.get("arguments")
            if given is not None:
                call["arguments"] += given if isinstance(given, str) else json.dumps(given)
            call["beside"].update(
                {k: v for k, v in piece.items() if k not in ("id", "index", "type", "function")}
            )
        stop = choice.get("finish_reason") or stop
    read = [call_from(call["name"], call["arguments"]) for call in calls]
    beside = {
        mine["id"]: theirs["beside"]
        for mine, theirs in zip(read, calls, strict=True)
        if theirs["beside"]
    }
    # Reasoning is wanted back only within a piece of work that uses tools.
    native = {"message": kept if read else {}, "calls": beside}
    yield (
        "end",
        {
            "calls": read,
            "native": native if native["message"] or beside else None,
            "cut": stop == "length",
            "refused": stop == "content_filter",
        },
    )


def responses_body(
    model: str, system: str, messages: list[dict], tools: list[dict], by: str
) -> dict:
    sent: list[dict] = []

    def pictures(content: list[dict]) -> list[dict]:
        return [
            {"type": "input_image", "image_url": image_url(block), "detail": "auto"}
            for block in images_of(content)
        ]

    for message in messages:
        if message["role"] == "user":
            text = {"type": "input_text", "text": text_of(message["content"])}
            sent.append({"role": "user", "content": [text, *pictures(message["content"])]})
        elif message["role"] == "assistant":
            native = native_data(message, by)
            if native:
                sent += native
                continue
            if message["text"]:
                sent.append({"role": "assistant", "content": message["text"]})
            sent += [
                {
                    "type": "function_call",
                    "call_id": call["id"],
                    "name": call["name"],
                    "arguments": json.dumps(call["arguments"]),
                }
                for call in message["calls"]
            ]
        else:
            shown = []
            for result in message["results"]:
                found = pictures(result["content"])
                text = text_of(result["content"])
                if found:
                    text = f"{text}\n(The picture follows.)".strip()
                    shown += [{"type": "input_text", "text": f"The picture {result['name']} gave:"}]
                    shown += found
                sent.append(
                    {"type": "function_call_output", "call_id": result["id"], "output": text}
                )
            if shown:
                sent.append({"role": "user", "content": shown})
    body = {
        "model": model,
        "instructions": system,
        "input": sent,
        "stream": True,
        # Nothing of the conversation is kept there, so the model's reasoning
        # is asked for in a sealed form that can be handed back.
        "store": False,
        "include": ["reasoning.encrypted_content"],
    }
    if tools:
        body["tools"] = [
            {
                "type": "function",
                "name": tool["name"],
                "description": tool["description"],
                "parameters": tool["schema"],
                "strict": False,
            }
            for tool in tools
        ]
    return body


async def responses_answer(events: AsyncIterator[dict]) -> AsyncIterator[tuple[str, object]]:
    calls: list[dict] = []
    items: list[dict] = []
    cut = refused = sealed = False
    async for event in events:
        kind = event.get("type")
        if kind == "response.output_text.delta":
            yield "text", event.get("delta", "")
        elif kind == "response.refusal.delta":
            refused = True
        elif kind == "response.output_item.done":
            item = dict(event.get("item") or {})
            if item.get("type") == "reasoning":
                if item.get("encrypted_content"):
                    sealed = True
                    items.append({k: v for k, v in item.items() if k not in ("status", "content")})
            elif item.get("type") == "function_call":
                call = call_from(item.get("name", ""), item.get("arguments", ""))
                calls.append(call)
                items.append(
                    {
                        "type": "function_call",
                        "call_id": call["id"],
                        "name": call["name"],
                        "arguments": json.dumps(call["arguments"]),
                    }
                )
            elif item.get("type") == "message":
                said = "".join(part.get("text", "") for part in item.get("content") or [])
                items.append({"role": "assistant", "content": said})
        elif kind == "response.incomplete":
            why = ((event.get("response") or {}).get("incomplete_details") or {}).get("reason")
            cut, refused = why == "max_output_tokens", why == "content_filter"
        elif kind == "response.failed":
            error = (event.get("response") or {}).get("error") or {}
            raise error_from(200, json.dumps(error))
    native = items if sealed else None
    yield "end", {"calls": calls, "native": native, "cut": cut, "refused": refused}


def anthropic_body(
    model: str, system: str, messages: list[dict], tools: list[dict], by: str
) -> dict:
    sent: list[dict] = []

    def blocks(content: list[dict]) -> list[dict]:
        return [
            {"type": "text", "text": block["text"] or "(nothing)"}
            if block["type"] == "text"
            else {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": block["media_type"],
                    "data": block["data"],
                },
            }
            for block in content
        ]

    for message in messages:
        if message["role"] == "user":
            sent.append({"role": "user", "content": blocks(message["content"])})
        elif message["role"] == "assistant":
            content = native_data(message, by)
            if not content:
                content = [{"type": "text", "text": message["text"]}] if message["text"] else []
                content += [
                    {
                        "type": "tool_use",
                        "id": call["id"],
                        "name": call["name"],
                        "input": call["arguments"],
                    }
                    for call in message["calls"]
                ]
            sent.append(
                {"role": "assistant", "content": content or [{"type": "text", "text": "(nothing)"}]}
            )
        else:
            results = [
                {
                    "type": "tool_result",
                    "tool_use_id": result["id"],
                    "content": blocks(result["content"]) or "(nothing)",
                    **({"is_error": True} if result["error"] else {}),
                }
                for result in message["results"]
            ]
            sent.append({"role": "user", "content": results})
    # What comes before each of these marks is read from the server's cache
    # when it is sent again, which every step of a long piece of work does.
    mark = {"cache_control": {"type": "ephemeral"}}
    if sent and sent[-1]["role"] == "user":
        last = sent[-1]["content"]
        last[-1] = {**last[-1], **mark}
    body = {"model": model, "messages": sent, "stream": True}
    if system:
        body["system"] = [{"type": "text", "text": system, **mark}]
    if tools:
        body["tools"] = [
            {
                "name": tool["name"],
                "description": tool["description"],
                "input_schema": tool["schema"],
            }
            for tool in tools
        ]
    return body


async def anthropic_answer(events: AsyncIterator[dict]) -> AsyncIterator[tuple[str, object]]:
    blocks: dict[int, dict] = {}
    given: dict[int, str] = {}
    stop = ""
    async for event in events:
        kind = event.get("type")
        if kind == "content_block_start":
            blocks[event["index"]] = dict(event["content_block"])
            if text := event["content_block"].get("text"):
                yield "text", text
        elif kind == "content_block_delta":
            index, delta = event["index"], event["delta"]
            block = blocks.setdefault(index, {"type": "text", "text": ""})
            sort = delta.get("type")
            if sort == "text_delta":
                block["text"] = block.get("text", "") + delta["text"]
                yield "text", delta["text"]
            elif sort == "input_json_delta":
                given[index] = given.get(index, "") + delta["partial_json"]
            elif sort == "thinking_delta":
                block["thinking"] = block.get("thinking", "") + delta["thinking"]
            elif sort == "signature_delta":
                block["signature"] = block.get("signature", "") + delta["signature"]
        elif kind == "message_delta":
            stop = event.get("delta", {}).get("stop_reason") or stop
    calls = []
    content = []
    for index in sorted(blocks):
        block = blocks[index]
        if block["type"] == "tool_use":
            call = call_from(block["name"], given.get(index) or block.get("input") or {})
            calls.append(call)
            block = {**block, "id": call["id"], "input": call["arguments"]}
        elif block["type"] == "text" and not block.get("text"):
            continue
        content.append(block)
    thought = any(block["type"] not in ("text", "tool_use") for block in content)
    yield (
        "end",
        {
            "calls": calls,
            "native": content if thought else None,
            "cut": stop == "max_tokens",
            "refused": stop == "refusal",
        },
    )


SPOKEN = {
    "openai": (openai_body, openai_answer),
    "responses": (responses_body, responses_answer),
    "anthropic": (anthropic_body, anthropic_answer),
}
OUTPUT_LIMIT_KEYS = {
    "openai": "max_tokens",
    "responses": "max_output_tokens",
    "anthropic": "max_tokens",
}
# The Anthropic protocol will not do without a limit.
ANTHROPIC_OUTPUT_TOKENS = 32_000


# ---- tools for a model that has no tool calling of its own ----

TOOLS_IN_WORDS = """

# Your tools

You use a tool by writing a call in exactly this form, and then stopping:

<tool_call>
{"name": "the tool's name", "arguments": {"its": "arguments"}}
</tool_call>

The arguments are JSON. You may write several calls, one after another. The \
results come back to you in the next message, in <tool_result> tags; never \
write those yourself, and never say that you did something unless its result \
says so. When you need no more tools, write your reply with no call in it. \
These are your tools, each with the JSON schema of its arguments:
"""


# Said again beside the newest message: a model that was taught another way of
# calling tools falls back to it when these are only described far above, and
# its server may drop what it then writes.
WRITE_CALLS = (
    '(To use a tool, write it out as plain text: <tool_call>{"name": "...", "arguments":'
    " {...}}</tool_call>. A call made in any other way is lost.)"
)


def in_words(system: str, messages: list[dict], tools: list[dict]) -> tuple[str, list[dict]]:
    """The same conversation with its tools, calls and results as text."""
    if tools:
        system += TOOLS_IN_WORDS + "\n".join(
            f"\n## {tool['name']}\n{tool['description']}\n{json.dumps(tool['schema'])}"
            for tool in tools
        )
    said = []
    for message in messages:
        if message["role"] == "assistant":
            text = message["text"]
            for call in message["calls"]:
                written = json.dumps({"name": call["name"], "arguments": call["arguments"]})
                text += f"\n<tool_call>\n{written}\n</tool_call>"
            said.append({"role": "assistant", "text": text.strip(), "calls": []})
        elif message["role"] == "tool":
            content = []
            for result in message["results"]:
                failed = ' failed="true"' if result["error"] else ""
                text = text_of(result["content"])
                content.append(
                    {
                        "type": "text",
                        "text": f'<tool_result name="{result["name"]}"{failed}>\n{text}\n</tool_result>',
                    }
                )
                content += images_of(result["content"])
            said.append({"role": "user", "content": content})
        else:
            said.append(message)
    if tools and said and said[-1]["role"] == "user":
        reminder = {"type": "text", "text": WRITE_CALLS}
        said[-1] = {**said[-1], "content": [*said[-1]["content"], reminder]}
    return system, said


# ---- asking ----


def error_from(status: int, body: str) -> EndpointError:
    said = body
    try:
        found = json.loads(body)
        found = found[0] if isinstance(found, list) and found else found
        inner = found.get("error", found)
        said = inner if isinstance(inner, str) else inner.get("message") or json.dumps(inner)
    except (ValueError, AttributeError):
        pass
    said = " ".join(str(said).split())[:MAX_ERROR_CHARS]
    if status == 413 or (status in (200, 400, 422, 500) and TOO_LONG.search(said)):
        return TooLong(said)
    return EndpointError(f"{status}: {said}" if status != 200 else said)


async def server_events(response: httpx.Response) -> AsyncIterator[dict]:
    """The events of a streamed answer. A server that does not stream sends
    one whole JSON answer, which is passed on as one event."""
    if (
        "json" in response.headers.get("content-type", "")
        and "event-stream" not in (response.headers["content-type"])
    ):
        await response.aread()
        whole = response.json()
        if isinstance(whole, dict) and whole.get("error"):
            raise error_from(200, response.text)
        yield whole
        return
    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            return
        try:
            event = json.loads(data)
        except ValueError:
            continue
        if isinstance(event, dict):
            if event.get("error"):
                raise error_from(200, json.dumps(event))
            yield event


def without(body: dict, said: str) -> bool:
    """Take out of a request what the server says it does not know, where
    Clank can do without it. Whether anything was taken."""
    if "include" in body and re.search(r"encrypted|include", said, re.IGNORECASE):
        del body["include"]
        return True
    if "max_tokens" in body and "max_completion_tokens" in said:
        body["max_completion_tokens"] = body.pop("max_tokens")
        return True
    return False


# What each model was found to hold, by address and name, until the next restart.
FOUND_HOLDS: dict[tuple[str, str], int] = {}
# Used where nobody says; and the most made use of, since all of it is sent
# again at every step and even a model that can hold more is slow to read it.
USUAL_HOLDS, MOST_HOLDS = 128_000, 400_000
# The names servers give it in their list of models: vLLM, OpenRouter and
# others, LM Studio, Anthropic.
HOLDS_NAMES = ("max_model_len", "context_length", "max_context_length", "max_input_tokens")


async def holds(client: httpx.AsyncClient, endpoint: Endpoint, model: str) -> int:
    """How many tokens a model can hold: what the person set, or what its
    server says in its list of models, or the usual."""
    if endpoint.context_tokens:
        return endpoint.context_tokens
    at = (endpoint.url, model)
    if at not in FOUND_HOLDS:
        found = 0
        if not endpoint.check_certificate:
            client = unchecked_client()
        parts = urlsplit(endpoint.address)
        path = parts.path.removesuffix(PROTOCOLS[endpoint.protocol]) + "/models"
        try:
            reply = await client.get(
                urlunsplit(parts._replace(path=path)),
                headers={**endpoint.request_headers(), "Accept": "application/json"},
                timeout=10,
            )
            listed = reply.json()["data"] if reply.status_code == 200 else []
            entry = next((item for item in listed if item.get("id") == model), {})
            found = next((int(entry[name]) for name in HOLDS_NAMES if entry.get(name)), 0)
        except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
            pass  # Many servers have no such list; the usual is a fair guess.
        FOUND_HOLDS[at] = min(found, MOST_HOLDS) or USUAL_HOLDS
    return FOUND_HOLDS[at]


@functools.cache
def unchecked_client() -> httpx.AsyncClient:
    """For the endpoints whose certificate a person said not to check."""
    return httpx.AsyncClient(verify=False)


# How a model was found to call tools, where that is not what its endpoint's
# setting says: by its name, for as long as the server runs.
FOUND_WAYS: dict[str, str] = {}
# A server saying that it, or the model, has no tool calling.
NO_TOOLS = re.compile(
    r"tool.{0,80}(not support|unsupported|not available|not enabled|requires)"
    r"|(not support|unsupported|unrecognized|unknown|unexpected|extra|no endpoints).{0,80}\btool",
    re.IGNORECASE | re.DOTALL,
)


async def complete(
    client: httpx.AsyncClient,
    endpoint: Endpoint,
    model: str,
    system: str,
    messages: list[dict],
    tools: list[dict],
) -> AsyncIterator[tuple[str, object]]:
    """One message from the model: ("text", a piece of it) as it is written,
    then ("end", the finished message, in the plain form, with `cut` if it
    ran out of room).

    The way it is given tools is put right here when it proves to be the wrong
    one. A server with no tool calling says so, and the tools are then
    described in words. A server that has it, asked in words, may read a
    call out of the model's text and drop it, so that nothing arrives at
    all; it is then asked in its own way."""
    name = f"{endpoint.name}/{model}"
    way = FOUND_WAYS.get(name, endpoint.tool_calls)
    empty = None
    for last in (False, True):
        asked = dataclasses.replace(endpoint, tool_calls=way)
        other = "native" if way == "text" else "text"
        try:
            async for kind, piece in complete_one_way(
                client, asked, model, system, messages, tools
            ):
                if kind == "end" and tools and way == "text" and not last:
                    nothing = not (piece["text"] or piece["calls"] or piece["refused"])
                    if nothing and not piece["cut"]:
                        empty = piece
                        break
                yield kind, piece
            else:
                if last:
                    log.info("%s: tools are given to it the %s way from now on", name, way)
                    FOUND_WAYS[name] = way
                return
        except TooLong:
            raise
        except EndpointError as error:
            if not tools or way != "native" or not NO_TOOLS.search(str(error)):
                raise
            if last:
                # So it has no other way, and it really did say nothing.
                yield "end", empty
                return
        way = other


async def complete_one_way(
    client: httpx.AsyncClient,
    endpoint: Endpoint,
    model: str,
    system: str,
    messages: list[dict],
    tools: list[dict],
) -> AsyncIterator[tuple[str, object]]:
    """The same, with tools given only the way the endpoint is set to."""
    if not endpoint.check_certificate:
        client = unchecked_client()
    by = f"{endpoint.name}/{model}"
    make, read = SPOKEN[endpoint.protocol]
    if endpoint.tool_calls == "text":
        system, messages = in_words(system, messages, tools)
        tools = []
    body = make(model, system, messages, tools, by)
    limit = endpoint.max_output_tokens
    if not limit and endpoint.protocol == "anthropic":
        limit = ANTHROPIC_OUTPUT_TOKENS
    if limit:
        body[OUTPUT_LIMIT_KEYS[endpoint.protocol]] = limit
    body.update(endpoint.extra)
    timeout = httpx.Timeout(endpoint.timeout_seconds, connect=CONNECT_SECONDS)
    sieve = Sieve(endpoint.thinks_first)
    text = ""
    tried = 0
    while True:
        tried += 1
        wait = min(2.0**tried, LONGEST_WAIT_SECONDS)
        begun = False
        try:
            async with client.stream(
                "POST",
                endpoint.address,
                json=body,
                headers=endpoint.request_headers(),
                timeout=timeout,
            ) as response:
                if response.status_code >= 400:
                    said = (await response.aread()).decode("utf-8", errors="replace")
                    error = error_from(response.status_code, said)
                    if isinstance(error, TooLong):
                        raise error
                    if response.status_code == 400 and without(body, said):
                        continue
                    if response.status_code not in RETRY_STATUSES or tried >= TRIES:
                        raise error
                    asked = response.headers.get("retry-after", "")
                    if asked.isdigit():
                        wait = min(int(asked), LONGEST_WAIT_SECONDS)
                    log.info("endpoint %s: %s; trying again", endpoint.name, error)
                else:
                    end = None
                    async for kind, piece in read(server_events(response)):
                        begun = True
                        if kind == "end":
                            end = piece
                            continue
                        shown = sieve.take(piece)
                        if shown:
                            text += shown
                            yield "text", shown
                    if left := sieve.end():
                        text += left
                        yield "text", left
                    calls = end["calls"] or written_calls(sieve.calls)
                    native = end["native"]
                    if native and not end["calls"] and calls:
                        # Calls found in its text are not in what it sent beside it.
                        native = None
                    yield (
                        "end",
                        {
                            "role": "assistant",
                            "text": text.strip(),
                            "calls": calls,
                            "native": {"by": by, "data": native} if native else None,
                            "cut": end["cut"],
                            "refused": end["refused"],
                        },
                    )
                    return
        except httpx.HTTPError as error:
            if begun or tried >= TRIES:
                raise EndpointError(
                    f"{endpoint.name} could not be reached: {type(error).__name__}"
                ) from None
        await asyncio.sleep(wait)
