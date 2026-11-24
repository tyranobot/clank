"""Sources read from a remote MCP server: the data is what one tool call returns.

Options:
  server     the name of a server under [mcp_servers] in the config, or
  url        the server's Streamable HTTP address; may contain {placeholders}
             from [variables], like a JSON source's url
  tool       the tool to call
  arguments  a table of arguments for it (optional). Text in it may hold
             {placeholders}: values a widget sends (see client_variables), so
             one source can answer any search, and anything under [variables]
  headers    a table of request headers (optional), for a source that gives
             its own `url`; values may contain {placeholders}. A source that
             names a `server` uses that server's headers instead
  select     a JMESPath expression (jmespath.org) applied to the result
  actions    tools a button on a display may call: see below

The data is the tool's structured result if it has one, otherwise its text,
read as JSON where it is JSON. The "refresh" action drops the cached copy.

Servers. A server listed under [mcp_servers] has a name, a url and a line
`about` it. One listed in config.toml, which Clank can edit, must be on the
public internet and is sent no headers. One a person lists in
config.local.toml may carry headers (a token) and may be anywhere, and names
under `tools` the tools that change things which may be called with it.

Declared actions. [sources.<name>.actions.<action>] with `tool`, `arguments`
and `params` (the names a widget may pass) calls a tool when a person taps a
button. On a server a person listed, only the tools that person named under
its `tools` may be called this way; on a public server Clank listed, any may.
"""

import asyncio
import json

from desk_display.mcp_client import McpError, call_tool
from desk_display.providers.web import fill, is_public, known_values, refresh_now, shaped
from desk_display.sources import FetchContext, Provider, Source, SourceError

MAX_PARAMS = 20
MAX_PARAM_LENGTH = 500
MAX_ACTION_REPLY = 4000


def placed(text: str, context: FetchContext) -> str:
    try:
        return text.format_map(context.variables)
    except KeyError as missing:
        raise SourceError(f"Set {missing.args[0]} under [variables] in config.local.toml") from None


def reach(source: Source, context: FetchContext) -> tuple[str, dict]:
    """Where the source's server is, and the headers to send it."""
    options = source.options
    if options.get("server"):
        if not options.get("server_url"):
            raise SourceError(f"There is no server '{options['server']}' under [mcp_servers]")
        sent = options.get("server_headers", {})
        return options["server_url"], {name: placed(str(v), context) for name, v in sent.items()}
    if not isinstance(options.get("url"), str):
        raise SourceError("An mcp source needs a 'server' or a 'url'")
    sent = options.get("headers", {})
    return placed(options["url"], context), {
        name: placed(str(value), context) for name, value in sent.items()
    }


def request_of(source: Source, context: FetchContext, client_values: dict) -> dict:
    if not isinstance(source.options.get("tool"), str):
        raise SourceError("An mcp source needs a 'tool'")
    url, headers = reach(source, context)
    return {
        "url": url,
        "tool": source.options["tool"],
        "arguments": fill(
            source.options.get("arguments", {}), known_values(context, client_values)
        ),
        "headers": headers,
    }


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return json.dumps(request_of(source, context, client_values), sort_keys=True)


async def fetch_tool(source: Source, context: FetchContext, key: str) -> object:
    request = json.loads(key)
    try:
        data = await call_tool(
            request["url"], request["tool"], request["arguments"], request["headers"]
        )
    except McpError as error:
        raise SourceError(str(error)) from None
    return shaped(source, data)


async def run_tool_action(source: Source, context: FetchContext, name: str, params: dict) -> dict:
    """Call the tool one of the source's declared actions names, with what a
    widget passed."""
    spec = source.options["actions"][name]
    tool = spec.get("tool")
    if not isinstance(tool, str):
        raise SourceError(f"The action '{name}' needs a tool")
    allowed = spec.get("params", [])
    passed = {key: value for key, value in params.items() if key in allowed}
    if len(passed) > MAX_PARAMS or not all(
        isinstance(value, (str, int, float, bool)) and len(str(value)) <= MAX_PARAM_LENGTH
        for value in passed.values()
    ):
        raise SourceError("That is more than this action takes")
    url, headers = reach(source, context)
    if source.options.get("server_by_hand"):
        # A server that may carry the person's token: only what they named.
        if tool not in source.options.get("server_tools", []):
            raise SourceError(
                f"The tool '{tool}' may not be called from a button until a person adds it "
                f"to tools under [mcp_servers.{source.options['server']}] in config.local.toml"
            )
    elif not await asyncio.to_thread(is_public, url):
        raise SourceError(
            "A server on this computer or the home network has to be listed in "
            "config.local.toml, by a person"
        )
    arguments = fill(spec.get("arguments", {}), {**known_values(context, {}), **passed})
    try:
        reply = await call_tool(url, tool, arguments, headers)
    except McpError as error:
        raise SourceError(str(error)) from None
    if len(json.dumps(reply, default=str)) > MAX_ACTION_REPLY:
        reply = None
    return {"ok": True, "reply": reply}


MCP_PROVIDER = Provider(key=request_key, fetch=fetch_tool, actions={"refresh": refresh_now})
