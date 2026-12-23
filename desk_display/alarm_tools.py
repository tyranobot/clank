"""Alarm and timer tools for the voice assistant, served over MCP on stdio.

Claude Code starts this module for the length of a voice request (see
`[voice.brain.mcp]` in the config). The alarms themselves are kept by the
running display server (desk_display/alarms.py); these tools ask it.

Run by hand: python -m desk_display.alarm_tools --config config.toml
"""

import argparse
from datetime import datetime
from pathlib import Path

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display.config import load_settings

TIMEOUT_SECONDS = 15
INSTRUCTIONS = """\
Alarms, timers and reminders that ring on the display, and a stopwatch. Times are local, written as ISO
8601 without an offset, e.g. 2026-11-21T07:00:00. An alarm for a time of day
that has already passed today is meant for tomorrow. Say back what you set,
with the day and time. When someone says stop, quiet or snooze while one is
ringing, call stop_alarm at once."""


class AlarmToolError(ToolError):
    """A request about alarms failed; the message is fit to say aloud."""


def create_server(base_url: str) -> MCPServer:
    server = MCPServer("alarms", instructions=INSTRUCTIONS)

    def ask(method: str, path: str, **body: object) -> dict:
        try:
            response = httpx.request(method, base_url + path, json=body, timeout=TIMEOUT_SECONDS)
            answer = response.json()
        except (httpx.HTTPError, ValueError):
            raise AlarmToolError("The display server did not answer.") from None
        if response.status_code >= 400:
            raise AlarmToolError(str(answer.get("error", "That could not be done.")))
        return answer

    @server.tool()
    def set_alarm(time: str, label: str = "", repeat: str = "") -> dict:
        """Set an alarm for a local date and time. `repeat` may be "daily",
        "weekdays" or "weekends"; leave it empty for once only. `label` is a
        few words on what it is for, if the person said."""
        try:
            at = datetime.fromisoformat(time).astimezone().timestamp()
        except ValueError:
            raise AlarmToolError("Give the time as, for example, 2026-11-21T07:00:00.") from None
        return ask("POST", "/api/alarms", at=at, label=label, repeat=repeat, kind="alarm")

    @server.tool()
    def set_timer(minutes: float, label: str = "") -> dict:
        """Start a timer that rings after this many minutes (fractions allowed:
        0.5 is thirty seconds)."""
        if minutes <= 0:
            raise AlarmToolError("A timer needs a length of time.")
        return ask("POST", "/api/alarms", in_seconds=minutes * 60, label=label, kind="timer")

    @server.tool()
    def set_reminder(time: str, about: str, repeat: str = "") -> dict:
        """Remind the person of something at a local date and time: a soft
        chime, and the words on the screen until they have seen them. `about`
        is what to do, in a few words, as said to them ("Call your mom").
        For something to wake them, or that must be heard, set an alarm.
        `repeat` as for an alarm."""
        try:
            at = datetime.fromisoformat(time).astimezone().timestamp()
        except ValueError:
            raise AlarmToolError("Give the time as, for example, 2026-11-21T07:00:00.") from None
        return ask("POST", "/api/alarms", at=at, label=about, repeat=repeat, kind="reminder")

    @server.tool()
    def add_time(timer_id: str, minutes: float) -> dict:
        """Give a running timer more minutes, or with a negative number fewer."""
        return ask("PATCH", f"/api/alarms/{timer_id}", add_seconds=minutes * 60)

    @server.tool()
    def stopwatch(do: str) -> dict:
        """The stopwatch every display shows: "start" (or go on), "stop",
        "lap" or "reset". Gives the seconds on it."""
        return ask("POST", "/api/stopwatch", do=do)

    @server.tool()
    def list_alarms() -> dict:
        """Every alarm, timer and reminder that is set, soonest first, each with the id
        cancel_alarm needs, whether it is ringing now, and the stopwatch."""
        return ask("GET", "/api/alarms")

    @server.tool()
    def cancel_alarm(alarm_id: str) -> dict:
        """Remove an alarm or timer for good, including one that repeats."""
        return ask("DELETE", f"/api/alarms/{alarm_id}")

    @server.tool()
    def stop_alarm(snooze_minutes: float = 0) -> dict:
        """Silence whatever is ringing. With snooze_minutes it rings again that
        many minutes from now. A repeating alarm stays set for next time."""
        return ask("POST", "/api/alarms/stop", snooze_minutes=snooze_minutes)

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Alarm tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    settings = load_settings(args.config)
    create_server(f"http://{settings.hosts[0]}:{settings.port}").run()


if __name__ == "__main__":
    main()
