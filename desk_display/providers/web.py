"""JSON-over-HTTP sources.

Options:
  url              may contain {placeholders}: any key under [variables] in the
                   config, plus {year}, {month} and {day} for today's local date
  method           "GET" (default) or "POST"
  body             what a POST sends, as JSON. Text in it may hold the same
                   {placeholders}; braces round anything else (a GraphQL
                   query's, say) are left as they are
  headers          sent with the request ({Authorization = "Bearer {token}"})
  pages            read several pages and join them into one list:
                   {param = "page", first = 1, count = 3, items = "results"}.
                   `param` is the query parameter that numbers the pages and
                   `items` where the list is in each reply (left out, the
                   reply is the list). At most MAX_PAGES are read.
  select           a JMESPath expression (jmespath.org) applied to the reply,
                   to serve only the part a widget needs, in the shape it
                   needs: "events[].{name: name, score: competitions[0].score}"
                   One function is added to JMESPath's own: local_time(n)
                   turns a moment counted in seconds or milliseconds since
                   1970 into words by this computer's clock ("Friday,
                   December 4, 2026, 5:15 PM"), for anything Clank will
                   read out, since a day worked out from such a number in
                   the head is often wrong
  capture_headers  response headers to pass along (an API's quota counters,
                   say). When set, the data is {"body": ..., "headers": {...}}.
  actions          things a button on a display may ask an outside service to
                   do: see "Declared actions" below

The "refresh" action drops the cached copy so the next read fetches again.

Declared actions. A source may list requests that change something, each a
table under [sources.<name>.actions.<action>]:

  method   "POST" (default), "PUT", "PATCH" or "DELETE"
  url      where to send it, with {placeholders} as above
  body     optional JSON to send, with {placeholders}
  headers  optional; the source's own are used otherwise
  params   the names a widget may pass (action(source, "complete", {id})).
           One that goes into the address must be a plain number, symbol or
           name; one used only in the body may be any text up to
           MAX_PARAM_LENGTH

A widget runs one with action(); nothing else can. An action declared in
config.toml may only reach the public internet. One that reaches this
computer, the home network or the tailnet (a light switch, say) is honoured
only when it is declared in config.local.toml, which only a person can edit.
"""

import asyncio
import ipaddress
import json
import re
import socket
from datetime import datetime
from urllib.parse import urlsplit

import httpx
import jmespath
from jmespath import functions
from jmespath.exceptions import JMESPathError

from desk_display.sources import (
    CLIENT_VALUE_PATTERN,
    FetchContext,
    Provider,
    Source,
    SourceError,
)

MAX_PAGES = 10
MAX_PARAMS = 20
MAX_PARAM_LENGTH = 500
# How much of a service's answer to an action is handed back to the widget.
MAX_ACTION_REPLY = 4000
ACTION_METHODS = ("POST", "PUT", "PATCH", "DELETE")
PLACEHOLDER = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")


def known_values(context: FetchContext, extra: dict) -> dict:
    now = datetime.now()
    return {
        **context.variables,
        **extra,
        "year": f"{now:%Y}",
        "month": f"{now:%m}",
        "day": f"{now:%d}",
    }


def resolve_url(source: Source, context: FetchContext, client_values: dict) -> str:
    try:
        return source.options["url"].format_map(known_values(context, client_values))
    except KeyError as missing:
        raise SourceError(f"Set {missing.args[0]} under [variables] in config.local.toml") from None


def fill(value: object, values: dict) -> object:
    """`value` with {name} filled in wherever `name` is one of `values`, all
    the way down. Other braces are left alone, unlike in an address."""
    if isinstance(value, str):
        return PLACEHOLDER.sub(
            lambda found: str(values[found[1]]) if found[1] in values else found[0], value
        )
    if isinstance(value, dict):
        return {key: fill(item, values) for key, item in value.items()}
    if isinstance(value, list):
        return [fill(item, values) for item in value]
    return value


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    """What identifies a fetch: its address, and whatever it would send."""
    url = resolve_url(source, context, client_values)
    if "body" not in source.options:
        return url
    body = fill(source.options["body"], known_values(context, client_values))
    return json.dumps({"url": url, "body": body}, sort_keys=True)


# A moment counted from 1970 that is bigger than this is in milliseconds:
# as seconds it would be the year 5138.
MILLISECONDS_FROM = 1e11


class SelectFunctions(functions.Functions):
    """What a select expression may call beyond JMESPath's own functions."""

    @functions.signature({"types": ["number", "null"]})
    def _func_local_time(self, moment: float | None) -> str | None:
        if moment is None:
            return None
        try:
            at = datetime.fromtimestamp(
                moment / 1000 if abs(moment) > MILLISECONDS_FROM else moment
            )
        except (OverflowError, OSError, ValueError):
            return None
        hour = at.hour % 12 or 12
        return (
            f"{at:%A}, {at:%B} {at.day}, {at.year}, {hour}:{at:%M} {'AM' if at.hour < 12 else 'PM'}"
        )


SELECT_OPTIONS = jmespath.Options(custom_functions=SelectFunctions())


def selected(expression: str, data: object) -> object:
    """`data` as a select expression shapes it."""
    return jmespath.search(expression, data, options=SELECT_OPTIONS)


def shaped(source: Source, data: object) -> object:
    expression = source.options.get("select")
    if not expression:
        return data
    try:
        return selected(expression, data)
    except JMESPathError as error:
        raise SourceError(f"The select expression is not valid: {error}") from None


async def ask(source: Source, context: FetchContext, url: str, body: object, params: dict):
    headers = fill(source.options.get("headers", {}), known_values(context, {}))
    method = str(source.options.get("method", "POST" if body is not None else "GET")).upper()
    if method not in ("GET", "POST"):
        raise SourceError("A source reads with GET or POST; other methods are for actions")
    response = await context.client.request(
        method, url, params=params or None, headers=headers, json=body
    )
    response.raise_for_status()
    return response


async def fetch_json(source: Source, context: FetchContext, key: str) -> object:
    url, body = key, None
    if "body" in source.options:
        sent = json.loads(key)
        url, body = sent["url"], sent["body"]
    pages = source.options.get("pages")
    if not pages:
        response = await ask(source, context, url, body, {})
        data = shaped(source, response.json())
        wanted = source.options.get("capture_headers")
        if not wanted:
            return data
        return {"body": data, "headers": {name: response.headers.get(name) for name in wanted}}
    joined: list = []
    first = int(pages.get("first", 1))
    for number in range(first, first + min(int(pages.get("count", 2)), MAX_PAGES)):
        response = await ask(source, context, url, body, {pages.get("param", "page"): number})
        reply = response.json()
        items = jmespath.search(pages["items"], reply) if pages.get("items") else reply
        if not isinstance(items, list) or not items:
            break
        joined += items
    return shaped(source, joined)


async def refresh_now(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: nothing to do here; the cache drops its copy after any action."""
    return {"ok": True}


def is_public(url: str) -> bool:
    """Whether an address is on the public internet, and nowhere nearer."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    try:
        found = socket.getaddrinfo(parts.hostname, parts.port or 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    return all(ipaddress.ip_address(entry[4][0]).is_global for entry in found)


async def run_declared(source: Source, context: FetchContext, name: str, params: dict) -> dict:
    """Run one of the source's declared actions with what a widget passed."""
    spec = source.options["actions"][name]
    if "tool" in spec:
        # A tool on an MCP server, not a web request (see providers/mcp_tool.py).
        from desk_display.providers.mcp_tool import run_tool_action

        return await run_tool_action(source, context, name, params)
    method = str(spec.get("method", "POST")).upper()
    if method not in ACTION_METHODS or not isinstance(spec.get("url"), str):
        raise SourceError(f"The action '{name}' needs a url and a method that changes something")
    allowed = spec.get("params", [])
    passed = {key: value for key, value in params.items() if key in allowed}
    if len(passed) > MAX_PARAMS or not all(
        isinstance(value, (str, int, float, bool)) and len(str(value)) <= MAX_PARAM_LENGTH
        for value in passed.values()
    ):
        raise SourceError("That is more than this action takes")
    # Only a plain name or number may become part of an address.
    plain = {
        key: value for key, value in passed.items() if CLIENT_VALUE_PATTERN.fullmatch(str(value))
    }
    try:
        url = spec["url"].format_map(known_values(context, plain))
    except KeyError as missing:
        raise SourceError(f"The action needs a plain value for {missing.args[0]}") from None
    by_hand = name in source.options.get("actions_by_hand", [])
    if not by_hand and not await asyncio.to_thread(is_public, url):
        raise SourceError(
            "An action that reaches this computer or the home network has to be "
            "declared in config.local.toml, by a person"
        )
    values = known_values(context, passed)
    headers = fill(
        spec.get("headers", source.options.get("headers", {})), known_values(context, {})
    )
    body = fill(spec["body"], values) if "body" in spec else None
    try:
        response = await context.client.request(method, url, headers=headers, json=body)
    except httpx.HTTPError as error:
        raise SourceError(f"The service could not be reached: {type(error).__name__}") from None
    if response.status_code >= 400:
        raise SourceError(f"The service said no ({response.status_code})")
    try:
        reply = response.json()
    except ValueError:
        reply = None
    if len(json.dumps(reply, default=str)) > MAX_ACTION_REPLY:
        reply = None
    return {"ok": True, "status": response.status_code, "reply": reply}


JSON_PROVIDER = Provider(key=request_key, fetch=fetch_json, actions={"refresh": refresh_now})
