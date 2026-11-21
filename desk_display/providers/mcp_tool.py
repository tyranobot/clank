"""Sources read from a remote MCP server: the data is what one tool call returns.

Options:
  url        the server's Streamable HTTP address; may contain {placeholders}
             from [variables], like a JSON source's url
  tool       the tool to call
  arguments  a table of arguments for it (optional)
  headers    a table of request headers (optional); values may contain
             {placeholders}, which is how a token kept in config.local.toml
             is sent

The data is the tool's structured result if it has one, otherwise its text,
read as JSON where it is JSON. The "refresh" action drops the cached copy.
"""

import json

from desk_display.mcp_client import McpError, call_tool
from desk_display.providers.web import refresh_now
from desk_display.sources import FetchContext, Provider, Source, SourceError


def fill(text: str, context: FetchContext) -> str:
    try:
        return text.format_map(context.variables)
    except KeyError as missing:
        raise SourceError(f"Set {missing.args[0]} under [variables] in config.local.toml") from None


def request_of(source: Source, context: FetchContext) -> dict:
    options = source.options
    for needed in ("url", "tool"):
        if not isinstance(options.get(needed), str):
            raise SourceError(f"An mcp source needs a '{needed}'")
    return {
        "url": fill(options["url"], context),
        "tool": options["tool"],
        "arguments": options.get("arguments", {}),
        "headers": {
            name: fill(str(value), context) for name, value in options.get("headers", {}).items()
        },
    }


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return json.dumps(request_of(source, context), sort_keys=True)


async def fetch_tool(source: Source, context: FetchContext, key: str) -> object:
    request = json.loads(key)
    try:
        return await call_tool(
            request["url"], request["tool"], request["arguments"], request["headers"]
        )
    except McpError as error:
        raise SourceError(str(error)) from None


MCP_PROVIDER = Provider(key=request_key, fetch=fetch_tool, actions={"refresh": refresh_now})
