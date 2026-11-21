"""Calendar tools for the voice assistant, served over MCP on stdio.

Claude Code starts this module for the length of a voice request (see
`[voice.brain.mcp]` in the config). The calendar is reached through a Google
Apps Script web app the user deploys once, `tools/google-calendar-bridge.gs`.
Its address is `calendar_bridge_url` under [variables] in config.local.toml. It
works like a password, so it stays in this process and never reaches Claude.

Run by hand: python -m desk_display.calendar_tools --config config.toml
"""

import argparse
from pathlib import Path

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display.config import load_settings

BRIDGE_VARIABLE = "calendar_bridge_url"
TIMEOUT_SECONDS = 30
INSTRUCTIONS = """\
These tools read and change the person's real Google Calendar.
Times are ISO 8601 with a UTC offset, e.g. 2026-11-21T15:00:00-05:00; all-day
events use plain dates, e.g. 2026-11-21.
Adding an event needs no confirmation. Before update_event or delete_event,
tell the person which event you mean and what will happen to it, and call the
tool only after they have said yes."""


class CalendarError(ToolError):
    """A calendar request failed; the message is fit to say aloud. Being a
    ToolError, it reaches Claude instead of a bare "tool failed"."""


class CalendarBridge:
    def __init__(self, url: str | None, user_agent: str) -> None:
        self.url = url
        self.user_agent = user_agent

    def call(self, action: str, **fields: object) -> object:
        if not self.url:
            raise CalendarError(
                f"Calendar editing is not set up: {BRIDGE_VARIABLE} is missing from "
                "config.local.toml. See tools/google-calendar-bridge.gs."
            )
        request = {
            "action": action,
            **{key: value for key, value in fields.items() if value is not None},
        }
        try:
            response = httpx.post(
                self.url,
                json=request,
                headers={"User-Agent": self.user_agent},
                follow_redirects=True,
                timeout=TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            body = response.json()
        except (httpx.HTTPError, ValueError):
            # Not the error's own text: it would include the secret address.
            raise CalendarError("The calendar could not be reached.") from None
        if not body.get("ok"):
            raise CalendarError(str(body.get("error", "The calendar refused that request.")))
        return body["result"]


def create_server(bridge: CalendarBridge) -> MCPServer:
    server = MCPServer("calendar", instructions=INSTRUCTIONS)

    @server.tool()
    def list_events(start: str, end: str) -> list[dict]:
        """Events on the calendar between two moments, each with the id that
        update_event and delete_event need."""
        return bridge.call("list", start=start, end=end)

    @server.tool()
    def create_event(
        title: str,
        start: str,
        end: str | None = None,
        all_day: bool = False,
        location: str = "",
        description: str = "",
    ) -> dict:
        """Add an event. A timed event needs start and end; an all-day event
        needs all_day=True and start as a date, with end (a date, not included)
        only when it lasts more than one day."""
        if not all_day and end is None:
            raise CalendarError("A timed event needs an end time.")
        return bridge.call(
            "create",
            title=title,
            start=start,
            end=end,
            all_day=all_day,
            location=location,
            description=description,
        )

    @server.tool()
    def update_event(
        event_id: str,
        title: str | None = None,
        start: str | None = None,
        end: str | None = None,
        location: str | None = None,
        description: str | None = None,
    ) -> dict:
        """Change an existing event; give only what should change. For a
        repeating event this changes the whole series. Call only after the
        person has agreed to this exact change."""
        return bridge.call(
            "update",
            id=event_id,
            title=title,
            start=start,
            end=end,
            location=location,
            description=description,
        )

    @server.tool()
    def delete_event(event_id: str) -> dict:
        """Delete an event (the whole series, if it repeats). Call only after
        the person has agreed to delete this exact event."""
        return bridge.call("delete", id=event_id)

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Calendar tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    settings = load_settings(args.config)
    url = settings.variables.get(BRIDGE_VARIABLE)
    create_server(CalendarBridge(str(url) if url else None, settings.user_agent)).run()


if __name__ == "__main__":
    main()
