"""Boats and ships in an area, from AIS Stream's live feed (aisstream.io).

Options:
  boxes         the areas to watch: a list of [[south, west], [north, east]],
                in degrees
  key_variable  the name under [variables] that holds the AIS Stream key
                (default "aisstream_api_key"; it belongs in config.local.toml)
  keep_minutes  how long a boat stays listed after it was last heard
                (default 30; boats at a dock often report only every few
                minutes)
  always        true to listen for as long as the server runs, whether or not
                anybody is looking, so that a display opens on what has been
                heard over the last keep_minutes and not on nothing

AIS Stream only streams: there is nothing to ask it for, only messages that
arrive as boats report. So the first read of a source opens a connection that
listens in the background, and every read returns what it has heard so far.
The connection is closed once nobody has read the source for IDLE_SECONDS,
and opened again by the next read, unless the source says `always`: then the
server opens it as it starts and it stays open. What it hears is kept in
memory only, and at most MAX_VESSELS boats per source.

The data is {"vessels": [...], "listening_since", "connected", "problem"};
each vessel has its MMSI, name, position, speed in knots, course, heading,
what it is doing and what kind of craft it is, when known.
"""

import asyncio
import contextlib
import json
import time

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from desk_display import state
from desk_display.sources import FetchContext, Provider, Source, SourceError

STREAM_URL = "wss://stream.aisstream.io/v0/stream"
# Close the connection when no display has read the source for this long.
IDLE_SECONDS = 180
# The most boats remembered per source; past it the longest silent goes first.
MAX_VESSELS = 500
# The longest a boat may stay listed after it was last heard.
MAX_KEEP_MINUTES = 720
# How long to wait for AIS Stream to answer. It is slow to: 17 seconds was
# measured, and a shorter wait never got through.
OPEN_SECONDS = 60
# Waits between attempts to reconnect, doubling up to the last.
RETRY_SECONDS = (5, 10, 30, 60, 300)

MESSAGE_TYPES = [
    "PositionReport",
    "StandardClassBPositionReport",
    "ExtendedClassBPositionReport",
    "ShipStaticData",
    "StaticDataReport",
]

# What a boat says it is doing (its navigational status).
STATUSES = {
    0: "Under way",
    1: "At anchor",
    2: "Not under command",
    3: "Restricted in manoeuvring",
    4: "Constrained by draught",
    5: "Moored",
    6: "Aground",
    7: "Fishing",
    8: "Under sail",
    14: "Emergency",
}


def craft_kind(code: object) -> str | None:
    """The kind of craft an AIS ship type number stands for."""
    if not isinstance(code, int) or code <= 0:
        return None
    named = {
        30: "Fishing",
        31: "Towboat",
        32: "Towboat",
        33: "Dredge",
        34: "Diving",
        35: "Military",
        36: "Sailboat",
        37: "Pleasure craft",
        50: "Pilot",
        51: "Search and rescue",
        52: "Tug",
        53: "Port tender",
        55: "Law enforcement",
        58: "Medical",
    }
    if code in named:
        return named[code]
    ranges = [(40, "High-speed craft"), (60, "Passenger"), (70, "Cargo"), (80, "Tanker")]
    for start, name in ranges:
        if start <= code < start + 10:
            return name
    return "Other"


def clean(text: object) -> str:
    """AIS text is padded with spaces and '@'; keep only what was meant."""
    return str(text or "").replace("@", " ").strip()


class Listener:
    """One open connection to AIS Stream, and the boats it has heard."""

    def __init__(
        self, subscription: dict, keep_seconds: float, name: str = "", always: bool = False
    ) -> None:
        self.subscription = subscription
        self.keep_seconds = keep_seconds
        # The source it listens for, and whether it goes on with nobody reading.
        self.name = name
        self.always = always
        self.vessels: dict[int, dict] = {}
        self.last_read = time.time()
        self.started = time.time()
        if name:
            self.remember(f"ais.{name}")
        self.connected = False
        self.problem: str | None = None
        self.task = asyncio.create_task(self.run())

    def remember(self, kept_as: str) -> None:
        """Start with the boats the last run of the server had heard, those
        still recent enough to show, and keep this run's for the next."""
        before = state.recall(kept_as)
        cutoff = time.time() - self.keep_seconds
        if isinstance(before, dict):
            with contextlib.suppress(KeyError, TypeError, ValueError):
                for vessel in before["vessels"][:MAX_VESSELS]:
                    if vessel["last_heard"] >= cutoff:
                        self.vessels[int(vessel["mmsi"])] = vessel
                self.started = float(before["started"])
        state.keep(
            kept_as,
            lambda: {"started": self.started, "vessels": [dict(v) for v in self.vessels.values()]},
        )

    def idle(self) -> bool:
        return not self.always and time.time() - self.last_read > IDLE_SECONDS

    async def run(self) -> None:
        attempt = 0
        while not self.idle():
            try:
                async with connect(STREAM_URL, open_timeout=OPEN_SECONDS, max_size=2**20) as socket:
                    await socket.send(json.dumps(self.subscription))
                    self.connected = True
                    while not self.idle():
                        try:
                            raw = await asyncio.wait_for(socket.recv(), timeout=30)
                        except TimeoutError:
                            continue
                        attempt = 0
                        self.problem = None
                        self.take(json.loads(raw))
                    return
            except (OSError, WebSocketException, TimeoutError, ValueError) as error:
                if not self.problem:
                    self.problem = f"Connection lost: {type(error).__name__}"
            finally:
                self.connected = False
            await asyncio.sleep(RETRY_SECONDS[min(attempt, len(RETRY_SECONDS) - 1)])
            attempt += 1

    def take(self, message: dict) -> None:
        if "error" in message:
            # AIS Stream says what is wrong (a bad key, say) and then hangs up.
            self.problem = clean(message["error"])[:120] or "AIS Stream refused the connection"
            return
        kind = message.get("MessageType")
        meta = message.get("MetaData") or {}
        body = (message.get("Message") or {}).get(kind) or {}
        mmsi = meta.get("MMSI")
        if not isinstance(mmsi, int) or not isinstance(kind, str):
            return
        vessel = self.vessels.get(mmsi)
        if vessel is None:
            if len(self.vessels) >= MAX_VESSELS:
                oldest = min(self.vessels, key=lambda key: self.vessels[key]["last_heard"])
                del self.vessels[oldest]
            vessel = self.vessels[mmsi] = {"mmsi": mmsi, "last_heard": time.time()}
        if clean(meta.get("ShipName")) and not vessel.get("name"):
            vessel["name"] = clean(meta.get("ShipName"))

        if kind.endswith("PositionReport"):
            lat, lon = body.get("Latitude", meta.get("latitude")), body.get("Longitude")
            if lon is None:
                lon = meta.get("longitude")
            if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
                return
            if abs(lat) > 90 or abs(lon) > 180:
                return
            vessel.update(lat=lat, lon=lon, last_heard=time.time())
            vessel["class"] = "A" if kind == "PositionReport" else "B"
            speed = body.get("Sog")
            vessel["speed"] = speed if isinstance(speed, (int, float)) and speed < 102 else None
            course = body.get("Cog")
            vessel["course"] = course if isinstance(course, (int, float)) and course < 360 else None
            heading = body.get("TrueHeading")
            vessel["heading"] = heading if isinstance(heading, int) and heading < 360 else None
            if kind == "PositionReport":
                vessel["status"] = STATUSES.get(body.get("NavigationalStatus"))
        elif kind == "ShipStaticData":
            vessel["name"] = clean(body.get("Name")) or vessel.get("name")
            vessel["kind"] = craft_kind(body.get("Type"))
            vessel["destination"] = clean(body.get("Destination")) or None
            vessel["callsign"] = clean(body.get("CallSign")) or None
            self.measure(vessel, body.get("Dimension"))
        elif kind == "StaticDataReport":
            name = clean((body.get("ReportA") or {}).get("Name"))
            if name:
                vessel["name"] = name
            report = body.get("ReportB") or {}
            if report.get("Valid"):
                vessel["kind"] = craft_kind(report.get("ShipType")) or vessel.get("kind")
                vessel["callsign"] = clean(report.get("CallSign")) or vessel.get("callsign")
                self.measure(vessel, report.get("Dimension"))

    @staticmethod
    def measure(vessel: dict, dimension: object) -> None:
        """Length and beam in metres, from the distances to the bow, stern and sides."""
        if not isinstance(dimension, dict):
            return
        length = (dimension.get("A") or 0) + (dimension.get("B") or 0)
        beam = (dimension.get("C") or 0) + (dimension.get("D") or 0)
        if 0 < length < 500:
            vessel["length"] = length
        if 0 < beam < 80:
            vessel["beam"] = beam

    def snapshot(self) -> dict:
        self.last_read = time.time()
        cutoff = time.time() - self.keep_seconds
        for mmsi in [
            mmsi for mmsi, vessel in self.vessels.items() if vessel["last_heard"] < cutoff
        ]:
            del self.vessels[mmsi]
        heard = [vessel for vessel in self.vessels.values() if "lat" in vessel]
        heard.sort(key=lambda vessel: vessel["last_heard"], reverse=True)
        return {
            "vessels": [dict(vessel) for vessel in heard],
            "listening_since": self.started,
            "connected": self.connected,
            "problem": self.problem,
        }


# One listener per distinct subscription, so a reload with new boxes or a new
# key starts afresh; one that is no longer read closes itself.
listeners: dict[str, Listener] = {}


def subscription_of(source: Source, context: FetchContext) -> dict:
    variable = source.options.get("key_variable", "aisstream_api_key")
    key = context.variables.get(variable)
    if not key:
        raise SourceError(f"Set {variable} under [variables] in config.local.toml")
    boxes = source.options.get("boxes")
    if not isinstance(boxes, list) or not boxes:
        raise SourceError("An ais_stream source needs 'boxes'")
    return {"APIKey": str(key), "BoundingBoxes": boxes, "FilterMessageTypes": MESSAGE_TYPES}


def request_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return json.dumps(subscription_of(source, context), sort_keys=True)


async def fetch_vessels(source: Source, context: FetchContext, key: str) -> object:
    listener = listeners.get(key)
    if listener is None or listener.task.done():
        for old in [old for old, other in listeners.items() if other.task.done()]:
            del listeners[old]
        # A source whose boxes or key changed has a new listener; one that
        # never goes idle has to be told its old one is done with.
        for old, other in list(listeners.items()):
            if other.name == source.name and other.always:
                other.task.cancel()
                del listeners[old]
        keep = min(float(source.options.get("keep_minutes", 30)), MAX_KEEP_MINUTES) * 60
        always = source.options.get("always") is True
        listener = listeners[key] = Listener(json.loads(key), keep, source.name, always)
    listener.always = source.options.get("always") is True
    return listener.snapshot()


AIS_STREAM_PROVIDER = Provider(key=request_key, fetch=fetch_vessels)
