"""A thermostat on the home network, read over HomeKit: no cloud, no account.

Options:
  device  the name it was paired under with tools/homekit_pair.py
  keys    the file that tool wrote (default: .cache/homekit.json)
  always  true to note readings from the moment the server starts

A source of this type reaches the home network, so it belongs in
config.local.toml, put there by a person. It only reads: nothing here can
change what the thermostat is set to.

The first read starts a watcher that asks the thermostat every SAMPLE_SECONDS
for as long as the server runs, so that a chart has a past to show and the
time the heating has run can be added up. It is kept in memory only:
HISTORY_POINTS averages of AVERAGE_OVER readings each (a day and a half). A
snapshot of it (see state.py) carries it across a restart.

The data is {"name", "model", "unit", "temperature", "humidity", "mode",
"state", "heat_to", "cool_to", "target", "fan", "fan_running", "note",
"read_at", "since", "ran", "history"}. Temperatures are in the unit the
thermostat itself shows ("F" or "C"). "mode" is what it is set to (off, heat,
cool, auto) and "state" what it is doing (idle, heating, cooling). "ran" is
minutes of heating and cooling today and yesterday, as far back as "since".
"""

import asyncio
import contextlib
import json
import time
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path

from desk_display import state
from desk_display.sources import FetchContext, Provider, Source, SourceError

PROJECT = Path(__file__).resolve().parents[2]
DEFAULT_KEYS = ".cache/homekit.json"
HAP_TYPES = ["_hap._tcp.local.", "_hap._udp.local."]
SAMPLE_SECONDS = 60
READ_WAIT_SECONDS = 20
# A reading older than this is asked for again when a display wants it.
FRESH_SECONDS = 20
# A day and a half of five-minute averages, for the chart.
AVERAGE_OVER = 5
HISTORY_POINTS = 432
# Two days of minutes, for adding up how long the system ran.
RAN_MINUTES = 2880
MAX_DEVICES = 8

# HomeKit's short names for what a thermostat reports.
THERMOSTAT = "4A"
INFORMATION = "3E"
NAME, MODEL = "23", "21"
DOING, SET_TO, TEMPERATURE, TARGET, SHOWS = "F", "33", "11", "35", "36"
COOL_TO, HEAT_TO, HUMIDITY, FAN_SET, FAN_DOING = "D", "12", "10", "BF", "AF"
# ecobee's own: a reminder the thermostat is showing, such as a service due.
ECOBEE_NOTE = "1B1515F2"
STATES = {0: "idle", 1: "heating", 2: "cooling"}
MODES = {0: "off", 1: "heat", 2: "cool", 3: "auto"}


def short(kind: str) -> str:
    """A HomeKit type, "00000011-0000-1000-8000-0026BB765291", as "11"."""
    return kind.split("-")[0].lstrip("0").upper() or "0"


def in_unit(celsius: object, unit: str, step: float = 0.1) -> float | None:
    """A temperature in the thermostat's own unit. What it is set to is a
    round number there, which the trip through Celsius leaves a hair off."""
    if not isinstance(celsius, int | float):
        return None
    value = celsius * 9 / 5 + 32 if unit == "F" else celsius
    return round(round(value / step) * step, 1)


def whole_sentences(text: str) -> str:
    """A reminder as the thermostat gives it, which is cut off mid-sentence
    when it is long: kept up to its last full stop."""
    text = " ".join(text.split())[:400]
    end = max(text.rfind(mark) for mark in ".!?")
    return text[: end + 1] if end > 0 else text


def reading(accessories: list[dict]) -> dict:
    """What the thermostat says now, from everything it lists."""
    values: dict[str, dict[str, object]] = {}
    for accessory in accessories:
        for service in accessory.get("services", []):
            kept = values.setdefault(short(service.get("type", "")), {})
            for one in service.get("characteristics", []):
                kept.setdefault(short(one.get("type", "")), one.get("value"))
    stat = values.get(THERMOSTAT)
    if stat is None:
        raise SourceError("That HomeKit device is not a thermostat")
    about = values.get(INFORMATION, {})
    unit = "F" if stat.get(SHOWS) == 1 else "C"
    note = stat.get(ECOBEE_NOTE)
    return {
        "name": str(stat.get(NAME) or about.get(NAME) or "Thermostat")[:80],
        "model": str(about.get(MODEL) or "")[:40],
        "unit": unit,
        "temperature": in_unit(stat.get(TEMPERATURE), unit),
        "humidity": stat.get(HUMIDITY) if isinstance(stat.get(HUMIDITY), int | float) else None,
        "mode": MODES.get(stat.get(SET_TO), "off"),
        "state": STATES.get(stat.get(DOING), "idle"),
        # The same as true and false, which history keeps as 1 and 0.
        "heating": stat.get(DOING) == 1,
        "cooling": stat.get(DOING) == 2,
        "heat_to": in_unit(stat.get(HEAT_TO), unit, 0.5),
        "cool_to": in_unit(stat.get(COOL_TO), unit, 0.5),
        "target": in_unit(stat.get(TARGET), unit, 0.5),
        "fan": "on" if stat.get(FAN_SET) == 0 else "auto",
        "fan_running": stat.get(FAN_DOING) == 2,
        "note": whole_sentences(note) if isinstance(note, str) else "",
        "read_at": time.time(),
    }


class Home:
    """The one connection to the home's HomeKit devices, made when first needed."""

    def __init__(self) -> None:
        self.controller = None
        self.keys: Path | None = None
        self.loaded_at = 0.0

    async def pairing(self, keys: Path, device: str):
        # Imported here: neither is needed unless a homekit source exists.
        from aiohomekit import Controller
        from zeroconf.asyncio import AsyncServiceBrowser, AsyncZeroconf

        try:
            changed_at = keys.stat().st_mtime
        except OSError:
            raise SourceError(
                "Nothing is paired yet: run tools/homekit_pair.py at the computer"
            ) from None
        if self.controller is None:
            self.zeroconf = AsyncZeroconf()
            self.browser = AsyncServiceBrowser(
                self.zeroconf.zeroconf, HAP_TYPES, handlers=[lambda **_: None]
            )
            self.controller = Controller(async_zeroconf_instance=self.zeroconf)
            await self.controller.async_start()
        if keys != self.keys or changed_at != self.loaded_at:
            try:
                held = json.loads(keys.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raise SourceError("The HomeKit pairing file cannot be read") from None
            for name, data in list(held.items())[:MAX_DEVICES]:
                if name not in self.controller.aliases:
                    self.controller.load_pairing(name, data)
            self.keys, self.loaded_at = keys, changed_at
        found = self.controller.aliases.get(device)
        if found is None:
            raise SourceError(f'No HomeKit device is paired as "{device}"')
        return found


HOME = Home()


class Watcher:
    """One thermostat, asked every minute for the life of the server."""

    def __init__(self, keys: Path, device: str, name: str = "") -> None:
        self.keys, self.device = keys, device
        self.latest: dict | None = None
        self.error = ""
        self.started_at = time.time()
        self.history: deque[dict] = deque(maxlen=HISTORY_POINTS)
        self.gathering: list[dict] = []
        # (when, what it was doing) each minute, for adding up the running time.
        self.minutes: deque[tuple[float, str]] = deque(maxlen=RAN_MINUTES)
        if name:
            self.remember(f"homekit.{name}")
        self.reading = asyncio.Lock()
        self.task = asyncio.create_task(self.run())

    def remember(self, kept_as: str) -> None:
        """Take up where the last run of the server left off, and keep this
        one's readings for the next."""
        before = state.recall(kept_as)
        now = time.time()
        if isinstance(before, dict):
            with contextlib.suppress(KeyError, TypeError, ValueError):
                self.history.extend(
                    one
                    for one in before["history"]
                    if now - one["time"] < HISTORY_POINTS * AVERAGE_OVER * SAMPLE_SECONDS
                )
                self.minutes.extend(
                    (float(at), str(did))
                    for at, did in before["minutes"]
                    if now - at < RAN_MINUTES * 60
                )
                self.started_at = float(before["started_at"])
        state.keep(
            kept_as,
            lambda: {
                "started_at": self.started_at,
                "history": list(self.history),
                "minutes": list(self.minutes),
            },
        )

    async def read(self) -> dict:
        # Imported here: it is not needed unless a homekit source exists.
        from aiohomekit.exceptions import HomeKitException

        async with self.reading:
            try:
                pairing = await HOME.pairing(self.keys, self.device)
                listed = await asyncio.wait_for(
                    pairing.list_accessories_and_characteristics(), READ_WAIT_SECONDS
                )
                self.latest, self.error = reading(listed), ""
            except SourceError as error:
                self.error = str(error)
                raise
            except (HomeKitException, OSError, TimeoutError, KeyError, ValueError):
                # The library has many ways to say the device did not answer.
                self.error = "The thermostat is not answering on the home network"
                raise SourceError(self.error) from None
            return self.latest

    async def run(self) -> None:
        while True:
            with contextlib.suppress(SourceError):
                self.note(await self.read())
            await asyncio.sleep(SAMPLE_SECONDS)

    def note(self, now: dict) -> None:
        self.minutes.append((now["read_at"], now["state"]))
        self.gathering.append(now)
        if len(self.gathering) < AVERAGE_OVER:
            return
        gathered, self.gathering = self.gathering, []

        def mean(field: str) -> float | None:
            known = [one[field] for one in gathered if one[field] is not None]
            return round(sum(known) / len(known), 1) if known else None

        self.history.append(
            {
                "time": gathered[-1]["read_at"],
                "temperature": mean("temperature"),
                "humidity": mean("humidity"),
                "heating": sum(one["state"] == "heating" for one in gathered) / len(gathered),
                "cooling": sum(one["state"] == "cooling" for one in gathered) / len(gathered),
            }
        )

    def ran(self) -> dict:
        """Minutes of heating and cooling today and yesterday, by this computer's clock."""
        midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
        days = {
            "today": (midnight.timestamp(), time.time()),
            "yesterday": ((midnight - timedelta(days=1)).timestamp(), midnight.timestamp()),
        }
        return {
            day: {
                state: sum(start <= at < end and did == state for at, did in self.minutes)
                for state in ("heating", "cooling")
            }
            for day, (start, end) in days.items()
        }

    async def snapshot(self) -> dict:
        latest = self.latest
        if latest is None or time.time() - latest["read_at"] > FRESH_SECONDS:
            latest = await self.read()
        return {
            **latest,
            "since": self.started_at,
            "ran": self.ran(),
            "history": {
                "times": [one["time"] for one in self.history],
                **{
                    field: [one[field] for one in self.history]
                    for field in ("temperature", "humidity", "heating", "cooling")
                },
            },
        }


# One watcher per source, started by its first read.
watchers: dict[str, tuple[str, Watcher]] = {}


async def fetch_home(source: Source, context: FetchContext, key: str) -> object:
    held = watchers.get(source.name)
    if held is None or held[0] != key or held[1].task.done():
        if held is not None:
            held[1].task.cancel()
        keys, device = json.loads(key)
        held = watchers[source.name] = (key, Watcher(PROJECT / keys, device, source.name))
    return await held[1].snapshot()


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    device = source.options.get("device")
    if not isinstance(device, str) or not device:
        raise SourceError("A homekit source needs device: the name it was paired under")
    keys = source.options.get("keys", DEFAULT_KEYS)
    if not isinstance(keys, str) or ".." in keys or keys.startswith("/"):
        raise SourceError("keys is a file inside the project folder")
    return json.dumps([keys, device])


HOMEKIT_PROVIDER = Provider(key=request_key, fetch=fetch_home)
