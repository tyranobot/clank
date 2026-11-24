"""Calling tools on remote MCP servers (Streamable HTTP).

Used by the `mcp` source type, which serves a tool's result to dashboards, and
by the workshop tools Claude uses to look a server over before adding one.
"""

import asyncio
import json

from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client

TIMEOUT_SECONDS = 30


class McpError(Exception):
    """A remote MCP server could not be used; the message says why."""


def _client(url: str, headers: dict[str, str] | None) -> Client:
    http_client = create_mcp_http_client(headers=headers or None)
    return Client(
        streamable_http_client(url, http_client=http_client),
        read_timeout_seconds=TIMEOUT_SECONDS,
        cache=None,
    )


async def _run(url: str, headers: dict[str, str] | None, work):
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS):
            async with _client(url, headers) as client:
                return await work(client)
    except McpError:
        raise
    except TimeoutError:
        raise McpError("The MCP server did not answer in time.") from None
    except Exception as error:  # noqa: BLE001 - the SDK raises many kinds, grouped or not
        raise McpError(f"The MCP server could not be used: {type(error).__name__}") from None


def result_data(result) -> object:
    """A tool result as plain data: its structured content if it has any,
    otherwise its text, read as JSON where it is JSON."""
    if result.structured_content is not None:
        return result.structured_content
    text = "\n".join(block.text for block in result.content if getattr(block, "text", None))
    try:
        return json.loads(text)
    except ValueError:
        return text


async def list_tools(url: str, headers: dict[str, str] | None = None) -> list[dict]:
    """The tools a server offers: name, description and input schema."""

    async def work(client: Client) -> list[dict]:
        listing = await client.list_tools()
        return [
            {
                "name": tool.name,
                "description": tool.description,
                "input": tool.input_schema,
                # What the server says of the tool: that it only reads.
                "reads_only": bool(getattr(tool.annotations, "read_only_hint", False)),
            }
            for tool in listing.tools
        ]

    return await _run(url, headers, work)


async def call_tool(
    url: str, tool: str, arguments: dict | None = None, headers: dict[str, str] | None = None
) -> object:
    """The data one tool call returns. Raises McpError if the tool reports an error."""

    async def work(client: Client) -> object:
        result = await client.call_tool(tool, arguments or {})
        data = result_data(result)
        if result.is_error:
            raise McpError(f"The tool reported an error: {str(data)[:300]}")
        return data

    return await _run(url, headers, work)
