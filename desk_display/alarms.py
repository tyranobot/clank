"""Alarms and timers that Clank keeps himself.

The server holds them, so they survive a display being closed or reloaded, and
writes them to the cache folder, so they survive a restart. When one comes due
it is marked as ringing and every display is told; the displays make the noise
and show the Stop and Snooze buttons. A timer is an alarm set a length of time
from now. A reminder is an alarm that asks rather than wakes: it chimes softly a
few times and stays on the screen until somebody has seen it. There is one
stopwatch, for everybody.
"""

import asyncio
import contextlib
import json
import secrets
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from pathlib import Path

REPEATS = {
    "": set(),
    "daily": {0, 1, 2, 3, 4, 5, 6},
    "weekdays": {0, 1, 2, 3, 4},
    "weekends": {5, 6},
}
KINDS = ("alarm", "timer", "reminder")
# An alarm nobody stops gives up after this long.
RING_SECONDS = 600
# One that came due while the server was off still rings if it is this recent.
LATE_SECONDS = 600
# A reminder says what it is for and makes little noise, so it waits longer.
REMINDER_SECONDS = 4 * 3600
MAX_ALARMS = 50
MAX_LAPS = 50
MAX_LABEL_LENGTH = 80


class AlarmError(ValueError):
    """An alarm could not be set or changed; the message is fit to say aloud."""


def next_repeat(at: float, repeat: str, after: float) -> float:
    """The next time a repeating alarm falls due after `after`, at the same
    time of day as `at`."""
    days = REPEATS[repeat]
    moment = datetime.fromtimestamp(at)
    while moment.timestamp() <= after or moment.weekday() not in days:
        moment += timedelta(days=1)
    return moment.timestamp()


class AlarmClock:
    def __init__(self, path: Path, changed: Callable[[], Awaitable[None]]) -> None:
        self.path = path
        # Called whenever the alarms change, so displays can be told.
        self.changed = changed
        self.alarms: list[dict] = []
        # {started, before, laps}: when it was last set going (0 while it is
        # stopped), the seconds counted before that, and the seconds at each
        # lap. None when there is nothing on it.
        self.stopwatch: dict | None = None
        self.stopwatch_path = path.with_name("stopwatch.json")
        self.load()

    def load(self) -> None:
        with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
            saved = json.loads(self.stopwatch_path.read_text(encoding="utf-8"))
            self.stopwatch = saved and {
                "started": float(saved["started"]),
                "before": float(saved["before"]),
                "laps": [float(lap) for lap in saved["laps"]][:MAX_LAPS],
            }
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        now = time.time()
        for alarm in saved if isinstance(saved, list) else []:
            if alarm.get("ringing") or alarm["at"] < now - LATE_SECONDS:
                # It was missed, or was ringing when the server stopped.
                if not alarm.get("repeat"):
                    continue
                alarm["at"] = next_repeat(alarm["at"], alarm["repeat"], now)
            alarm["ringing"] = False
            self.alarms.append(alarm)

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.alarms, indent=2) + "\n", encoding="utf-8")
        self.stopwatch_path.write_text(json.dumps(self.stopwatch) + "\n", encoding="utf-8")

    def told(self) -> dict:
        """All of it, as the displays are told. With the time here, since a
        tablet's own clock may be some seconds out."""
        return {"alarms": self.describe(), "stopwatch": self.stopwatch, "now": time.time()}

    def on_stopwatch(self) -> float:
        """The seconds on the stopwatch."""
        watch = self.stopwatch
        if watch is None:
            return 0.0
        return watch["before"] + (time.time() - watch["started"] if watch["started"] else 0)

    async def use_stopwatch(self, what: str) -> float:
        """ "start" (or go on), "stop", "lap", or "reset". Gives the seconds on
        it, as they were before a reset."""
        count = self.on_stopwatch()
        watch = self.stopwatch
        if what == "start":
            if watch is None:
                watch = {"started": 0.0, "before": 0.0, "laps": []}
            if not watch["started"]:
                watch["started"] = time.time()
            self.stopwatch = watch
        elif what == "reset":
            self.stopwatch = None
        elif watch is None:
            raise AlarmError("The stopwatch is not running.")
        elif what == "stop":
            watch["before"], watch["started"] = count, 0.0
        elif what == "lap":
            watch["laps"] = [*watch["laps"], count][-MAX_LAPS:]
        else:
            raise AlarmError("The stopwatch can be started, stopped, lapped or reset.")
        await self.settle()
        return count

    async def lengthen(self, alarm_id: str, seconds: float) -> dict | None:
        """Give a timer more time, or less. None if there is none with that id."""
        for alarm in self.alarms:
            if alarm["id"] == alarm_id and alarm["kind"] == "timer" and not alarm["ringing"]:
                alarm["at"] = max(alarm["at"] + seconds, time.time() + 1)
                await self.settle()
                return alarm
        return None

    def describe_one(self, alarm: dict) -> dict:
        """An alarm with its time written out for reading."""
        return {**alarm, "when": datetime.fromtimestamp(alarm["at"]).strftime("%A %-I:%M %p")}

    def describe(self) -> list[dict]:
        """Every alarm, soonest first."""
        return [
            self.describe_one(alarm) for alarm in sorted(self.alarms, key=lambda alarm: alarm["at"])
        ]

    async def add(self, at: float, label: str, repeat: str, kind: str) -> dict:
        if repeat not in REPEATS:
            raise AlarmError("An alarm can repeat daily, on weekdays or on weekends.")
        if kind not in KINDS:
            raise AlarmError("That is not an alarm, a timer or a reminder.")
        if len(self.alarms) >= MAX_ALARMS:
            raise AlarmError("There are too many alarms already.")
        now = time.time()
        if repeat:
            at = next_repeat(at, repeat, now)
        elif at <= now:
            raise AlarmError("That time has already passed.")
        alarm = {
            "id": secrets.token_hex(3),
            "kind": kind,
            "label": label.strip()[:MAX_LABEL_LENGTH],
            "at": at,
            "repeat": repeat,
            "set_at": now,
            "ringing": False,
        }
        self.alarms.append(alarm)
        await self.settle()
        return alarm

    async def cancel(self, alarm_id: str) -> bool:
        """Remove an alarm for good. False if there is none with that id."""
        kept = [alarm for alarm in self.alarms if alarm["id"] != alarm_id]
        if len(kept) == len(self.alarms):
            return False
        self.alarms = kept
        await self.settle()
        return True

    def finish(self, alarm: dict) -> None:
        """What becomes of an alarm once it has rung."""
        if alarm["repeat"]:
            alarm["at"] = next_repeat(alarm["at"], alarm["repeat"], time.time())
            alarm["ringing"] = False
        else:
            self.alarms.remove(alarm)

    async def stop(self, snooze_minutes: float = 0) -> list[dict]:
        """Silence whatever is ringing, and say what it was. With snooze, each
        rings once more that many minutes from now."""
        ringing = [alarm for alarm in self.alarms if alarm["ringing"]]
        for alarm in ringing:
            if snooze_minutes > 0:
                self.alarms.append(
                    {
                        **alarm,
                        "id": secrets.token_hex(3),
                        "at": time.time() + snooze_minutes * 60,
                        "repeat": "",
                        "ringing": False,
                    }
                )
            self.finish(alarm)
        if ringing:
            await self.settle()
        return ringing

    async def settle(self) -> None:
        self.save()
        await self.changed()

    async def run(self) -> None:
        """Watch the clock: start alarms that are due, and stop any that have
        rung too long. Runs for the life of the server."""
        while True:
            now = time.time()
            moved = False
            for alarm in list(self.alarms):
                if not alarm["ringing"] and alarm["at"] <= now:
                    alarm["ringing"] = True
                    alarm["rang_at"] = now
                    moved = True
                elif alarm["ringing"] and now - alarm.get("rang_at", now) > (
                    REMINDER_SECONDS if alarm["kind"] == "reminder" else RING_SECONDS
                ):
                    self.finish(alarm)
                    moved = True
            if moved:
                with contextlib.suppress(OSError):
                    await self.settle()
            await asyncio.sleep(1)
