"""Boats passing through river locks, from the US Army Corps of Engineers'
Lock Performance Monitoring System (ndc.ops.usace.army.mil), which needs no
key. A lock keeper logs every boat that arrives, so this knows of tows that no
shore receiver hears.

Options:
  locks  the locks to read, each the Corps' two-letter river code and
         two-digit lock number together: "OH01" is Emsworth on the Ohio
  hours   how far back to give a passage (default 12)
  always  true to go on reading with nobody looking, slowly, so that a
          display opens on every lock and not on the first few

The Corps publishes each lock's last thirty days, renews it every quarter of
an hour, and answers five requests a minute. So the first read starts a sweep
that reads one lock at a time, round and round, and every read returns what it
holds: a display that has just opened fills in over a few minutes. Each lock's
last answer is held in memory only, at most MAX_LOCKS of them. A tow locked
through in several cuts is given as one passage.

The data is {"passages": [...], "unread": [...]}, newest first. Each passage
has the lock's code, the boat's name and MMSI when the Corps has it,
`direction` ("up" or "down"), `barges`, when it arrived, when it started
locking and when it was through (seconds; null until it happens), and `state`:
"waiting", "locking" or "passed". `unread` names any lock not read yet.
"""

import asyncio
import json
import re
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from desk_display import state
from desk_display.sources import FetchContext, Provider, Source, SourceError

QUEUE_URL = "https://ndc.ops.usace.army.mil/ords/lpms/json/lock_queue_json"
MAX_LOCKS = 30
MAX_HOURS = 72
# Seconds between one lock and the next: while a display is looking, and
# while nobody is. The Corps allows five requests a minute.
QUICK_SECONDS = 15
SLOW_SECONDS = 60
# A display counts as looking for this long after a read.
WATCHED_SECONDS = 120
# Without `always`, the sweep stops when nobody has read for this long.
IDLE_SECONDS = 600
FIRST_WAIT_SECONDS = 3
# The Corps labels each time with the lock's zone, by its winter name.
ZONES = {"EST": "America/New_York", "CST": "America/Chicago"}
CODE = re.compile(r"^[A-Z]{2}[0-9]{2}$")


def moment(text: object, zone: ZoneInfo) -> float | None:
    """The Corps writes "11/24/26 10:40", in the lock's own time."""
    try:
        return datetime.strptime(str(text), "%m/%d/%y %H:%M").replace(tzinfo=zone).timestamp()
    except ValueError:
        return None


def passages_at(code: str, rows: object, since: float) -> list[dict]:
    """One lock's rows as passages. A tow too long for the chamber goes
    through in cuts, a row each with the same arrival; they are one passage."""
    found: dict[tuple, dict] = {}
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        zone = ZoneInfo(ZONES.get(str(row.get("timezone")), "America/New_York"))
        arrived = moment(row.get("arrivalDate"), zone)
        if arrived is None or arrived < since:
            continue
        name = " ".join(str(row.get("vesselName") or "").split())[:60]
        mmsi = row.get("MMSI") if isinstance(row.get("MMSI"), int) else None
        barges = row.get("numBarges") if isinstance(row.get("numBarges"), int) else None
        started = moment(row.get("SOLdate"), zone)
        ended = moment(row.get("endOfLockage"), zone)
        passage = found.setdefault(
            (mmsi or name, arrived),
            {
                "lock": code,
                "name": name,
                "mmsi": mmsi,
                "direction": {"U": "up", "D": "down"}.get(str(row.get("direction"))),
                "barges": barges,
                "arrived": arrived,
                "started": started,
                "ended": ended,
                "cuts": 0,
                "unfinished": False,
            },
        )
        passage["cuts"] += 1
        if started is not None:
            passage["started"] = min(started, passage["started"] or started)
        if ended is not None:
            passage["ended"] = max(ended, passage["ended"] or ended)
        else:
            passage["unfinished"] = True
    for passage in found.values():
        unfinished = passage.pop("unfinished")
        if passage["started"] is None:
            passage["state"] = "waiting"
        elif unfinished:
            passage["state"] = "locking"
            passage["ended"] = None
        else:
            passage["state"] = "passed"
    return list(found.values())


class Sweep:
    """The Corps answers five requests a minute and no more, so the locks are
    read one at a time, round and round, and each lock's last answer is held."""

    def __init__(
        self, codes: list[str], hours: float, client: httpx.AsyncClient, name: str = ""
    ) -> None:
        self.codes = codes
        self.hours = hours
        self.client = client
        self.always = False
        self.last_read = time.time()
        # code -> the rows last read for it, and codes whose last read failed.
        self.rows: dict[str, list] = {}
        self.failed: set[str] = set()
        if name:
            # The last run's answers, if they are recent enough to be worth
            # showing while this run reads each lock again.
            before = state.recall(f"locks.{name}", within=hours * 3600)
            if isinstance(before, dict):
                self.rows = {
                    code: rows
                    for code, rows in before.items()
                    if code in codes and isinstance(rows, list)
                }
            state.keep(f"locks.{name}", lambda: dict(self.rows) or None)
        self.task = asyncio.create_task(self.run())

    def watched(self) -> bool:
        return time.time() - self.last_read < WATCHED_SECONDS

    async def run(self) -> None:
        at = 0
        while self.always or time.time() - self.last_read < IDLE_SECONDS:
            code = self.codes[at % len(self.codes)]
            at += 1
            try:
                response = await self.client.get(
                    QUEUE_URL, params={"in_river": code[:2], "in_lock": code[2:]}
                )
                response.raise_for_status()
                # The Corps lets stray line breaks into its text, and says it
                # has been asked too often in a reply that is not a list.
                rows = json.loads(response.text, strict=False)
                if isinstance(rows, list):
                    self.rows[code] = rows
                    self.failed.discard(code)
                else:
                    self.failed.add(code)
            except (httpx.HTTPError, ValueError):
                self.failed.add(code)
            # The first round and a display that is looking go at the quick
            # pace; otherwise each lock is read about as often as it changes.
            quick = at < len(self.codes) or self.watched()
            await asyncio.sleep(QUICK_SECONDS if quick else SLOW_SECONDS)

    def snapshot(self) -> dict:
        self.last_read = time.time()
        if not self.rows and len(self.failed) >= min(len(self.codes), 3):
            raise SourceError("The Corps of Engineers' lock data is not answering")
        since = time.time() - self.hours * 3600
        passages = [
            passage
            for code, rows in self.rows.items()
            for passage in passages_at(code, rows, since)
        ]
        passages.sort(
            key=lambda passage: passage["ended"] or passage["started"] or passage["arrived"],
            reverse=True,
        )
        return {
            "passages": passages,
            "unread": [code for code in self.codes if code not in self.rows],
        }


# One sweep per source, started by its first read.
sweeps: dict[str, tuple[str, Sweep]] = {}


async def fetch_passages(source: Source, context: FetchContext, key: str) -> object:
    held = sweeps.get(source.name)
    if held is None or held[0] != key or held[1].task.done():
        if held is not None:
            held[1].task.cancel()
        hours = min(float(source.options.get("hours", 12)), MAX_HOURS)
        held = sweeps[source.name] = (
            key,
            Sweep(json.loads(key), hours, context.client, source.name),
        )
        # Give the first lock a moment, so the first read is not empty-handed.
        await asyncio.sleep(FIRST_WAIT_SECONDS)
    held[1].always = source.options.get("always") is True
    return held[1].snapshot()


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    codes = source.options.get("locks")
    if not isinstance(codes, list) or not codes or len(codes) > MAX_LOCKS:
        raise SourceError(f"A lock_queue source needs locks: up to {MAX_LOCKS} codes like 'OH01'")
    if not all(isinstance(code, str) and CODE.match(code) for code in codes):
        raise SourceError("Each lock is a river code and a lock number, like 'OH01'")
    return json.dumps(codes)


LOCK_QUEUE_PROVIDER = Provider(key=request_key, fetch=fetch_passages)
