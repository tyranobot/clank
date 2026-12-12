"""The radio: a display listens to shortwave through a receiver somebody has
put on the internet (a public KiwiSDR), with this server in between.

A display opens /ws/radio and says what it wants as JSON:

  {"type": "tune", "receiver": id, "freq": kHz, "mode": "usb", "zoom": 8}
  {"type": "stop"}

The first "tune" connects to that receiver; later ones retune it, or go to
another. Back come JSON lines saying how it stands,

  {"type": "state", "state": "connecting" | "playing" | "stopped" | "failed",
   "message", "receiver", "freq", "mode", "zoom", "rate"}

and the receiver's own stream as binary messages, told apart by the first
byte:

  1  sound: the signal strength as the receiver sends it (two bytes, low
     first; tenths of a dB above -127 dBm), then 16-bit samples, low byte
     first, at `rate` a second
  2  a line of waterfall: the zoom (one byte), the frequency in kHz at its
     left edge (a 4-byte float), then one byte for each of 1,024 steps
     across, which is that step's strength in dBm plus 268

The receiver is named by its id in the receivers source and its address is
looked up here, so a display cannot send this server anywhere; and the
address must be on the public internet. Nothing is kept: no sound is
recorded and nothing is written down. A receiver is a stranger's, shared
with other listeners, so a line to one is held only while a display is
listening: it closes when the display goes, when the person stops it, and
by itself after an hour in which nothing was touched.

The same goes for broadcasts (the `Broadcasts` class below): a station the
person has named in the config, such as a weather radio stream, is fetched
here and passed on to a display as it comes (/api/broadcast/<source>/<id>).
The display names the station by its id and never learns the stream's
address, which may carry a subscriber's key; the address must be on the
public internet at every step it leads to; and only sound is passed on.
"""

import asyncio
import contextlib
import ipaddress
import json
import logging
import re
import socket
import struct
import time
from collections.abc import AsyncIterator
from urllib.parse import urljoin, urlsplit

import httpx
import numpy
import websockets
from starlette.websockets import WebSocket, WebSocketDisconnect

from desk_display.providers.broadcasts import stations_of, stream_address
from desk_display.providers.web import is_public
from desk_display.sources import SourceCache, SourceError

log = logging.getLogger(__name__)

RECEIVERS_SOURCE = "radio_receivers"
RECEIVER_ID = re.compile(r"[0-9a-f]{6,16}")
# What a receiver may be asked for: each way of listening and the slice of
# spectrum it passes, in Hz either side of the dial.
MODES = {
    "am": (-4900, 4900),
    "amn": (-2500, 2500),
    "usb": (300, 2700),
    "lsb": (-2700, -300),
    "cw": (300, 700),
    "nbfm": (-6000, 6000),
}
TOP_KHZ = 30_000
MAX_ZOOM = 12
BINS = 1024
# The port a receiver answers on when its address gives none: the proxy
# that many sit behind listens where a receiver itself would.
PROXY = ".proxy.kiwisdr.com"
PROXY_PORT = 8073
OPEN_SECONDS = 12
QUIET_SECONDS = 8
KEEPALIVE_SECONDS = 1
LISTEN_LIMIT_SECONDS = 3600
MAX_LISTENERS = 2
# Messages waiting to go to a display. Past this, waterfall lines are
# dropped before sound is.
WAITING = 80
# What a receiver's name is in its own list of who is listening.
CALLED = "desk display"
# Waterfall lines a second, as the receivers number their speeds.
FALL_SPEED = 3
SOUND, FALL = b"\x01", b"\x02"

REFUSALS = {
    "1": "That receiver wants a password, or is full.",
    "5": "That receiver lets one listener in from each address, and one is on already.",
    "6": "That receiver is updating itself. Try it in a minute.",
}


class RadioError(Exception):
    """Listening could not go on; the message is fit to show the person."""


class LetGo(RadioError):
    """Listening was ended here, on purpose."""


def public_address(host: str, port: int) -> str:
    """One address for `host`, once every address it has is seen to be on
    the public internet. The line is then opened to that address itself, so
    that the name cannot come to mean somewhere nearer in between."""
    try:
        found = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except OSError:
        raise RadioError("That receiver could not be found.") from None
    addresses = [entry[4][0] for entry in found]
    if not addresses or not all(ipaddress.ip_address(one).is_global for one in addresses):
        raise RadioError("That receiver is not on the public internet.")
    return addresses[0]


def said(body: bytes) -> dict[str, str]:
    """A receiver's message as the names and values in it."""
    pairs = {}
    for pair in body.decode("latin-1").strip().split(" "):
        name, _, value = pair.partition("=")
        if name:
            pairs[name] = value
    return pairs


class Listening:
    """One display's radio: what it is tuned to, and the line to a receiver
    while there is one."""

    def __init__(self, radio: "Radio", websocket: WebSocket) -> None:
        self.radio = radio
        self.websocket = websocket
        self.out: asyncio.Queue[str | bytes] = asyncio.Queue(maxsize=WAITING)
        self.receiver = ""
        self.freq = 10_000.0
        self.mode = "am"
        self.zoom = 8
        self.rate = 12_000
        self.line: asyncio.Task | None = None
        self.sound: websockets.ClientConnection | None = None
        self.fall: websockets.ClientConnection | None = None
        self.touched = time.monotonic()

    def tell(self, state: str, message: str = "") -> None:
        """Say how it stands. Said even when the display is behind."""
        line = json.dumps(
            {
                "type": "state",
                "state": state,
                "message": message,
                "receiver": self.receiver,
                "freq": self.freq,
                "mode": self.mode,
                "zoom": self.zoom,
                "rate": self.rate,
            }
        )
        while self.out.full():
            self.out.get_nowait()
        self.out.put_nowait(line)

    def pass_on(self, data: bytes, needed: bool) -> None:
        """Send the display a piece of the stream, unless it is so far
        behind that only sound is still worth sending."""
        if self.out.qsize() >= (WAITING if needed else WAITING // 2):
            return
        self.out.put_nowait(data)

    async def send(self) -> None:
        """Everything for the display goes out here, one message at a time."""
        while True:
            message = await self.out.get()
            if isinstance(message, str):
                await self.websocket.send_text(message)
            else:
                await self.websocket.send_bytes(message)

    def wanted(self, message: dict) -> bool:
        """Take what a display asked to be tuned to; True if it is a
        different receiver from the one listened through now."""
        receiver = str(message.get("receiver") or "")
        if not RECEIVER_ID.fullmatch(receiver):
            raise RadioError("Which receiver?")
        try:
            freq = float(message.get("freq"))
            zoom = int(message.get("zoom", self.zoom))
        except (TypeError, ValueError):
            raise RadioError("That is not a frequency.") from None
        mode = str(message.get("mode") or "")
        if not 0 < freq < TOP_KHZ or mode not in MODES:
            raise RadioError("That is off the dial.")
        moved = receiver != self.receiver
        self.receiver, self.freq, self.mode = receiver, round(freq, 3), mode
        self.zoom = min(max(zoom, 0), MAX_ZOOM)
        self.touched = time.monotonic()
        return moved

    async def tune(self, message: dict) -> None:
        moved = self.wanted(message)
        if moved or self.line is None or self.line.done():
            await self.hang_up()
            if self.radio.listeners() >= MAX_LISTENERS:
                raise RadioError("Two radios are playing from this server already.")
            self.tell("connecting")
            self.line = asyncio.create_task(self.listen())
            return
        await self.retune()
        self.tell("playing")

    async def retune(self) -> None:
        """Tell the receiver where the dial is now."""
        low, high = MODES[self.mode]
        with contextlib.suppress(websockets.ConnectionClosed):
            if self.sound is not None:
                await self.sound.send(
                    f"SET mod={self.mode} low_cut={low} high_cut={high} freq={self.freq:.3f}"
                )
            if self.fall is not None:
                await self.fall.send(f"SET zoom={self.zoom} cf={self.shown():.3f}")

    def shown(self) -> float:
        """The middle of the waterfall: the dial, unless that would run the
        picture off either end of what a receiver covers."""
        half = TOP_KHZ / 2**self.zoom / 2
        return min(max(self.freq, half), TOP_KHZ - half)

    async def hang_up(self) -> None:
        if self.line is not None:
            self.line.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self.line
        self.line = None

    async def stop(self, message: str = "") -> None:
        await self.hang_up()
        self.tell("stopped", message)

    async def address(self) -> tuple[str, int, str]:
        """Where the chosen receiver answers: its name, its port, and the
        address the line is opened to."""
        try:
            held = await self.radio.sources.get(RECEIVERS_SOURCE)
        except (KeyError, SourceError):
            raise RadioError("The list of receivers is not to be had just now.") from None
        receivers = held["data"].get("receivers") if isinstance(held["data"], dict) else None
        chosen = next(
            (one for one in receivers or [] if one.get("id") == self.receiver),
            None,
        )
        if chosen is None:
            raise RadioError("That receiver has gone from the list.")
        parts = urlsplit(str(chosen.get("url") or ""))
        if parts.scheme != "http" or not parts.hostname:
            raise RadioError("That receiver cannot be reached from here.")
        port = parts.port or (PROXY_PORT if parts.hostname.endswith(PROXY) else 80)
        there = await asyncio.to_thread(public_address, parts.hostname, port)
        return parts.hostname, port, there

    async def listen(self) -> None:
        """Hold the line to the receiver until it drops or is hung up."""
        try:
            host, port, there = await self.address()
            # The same stamp on both lines makes them one listener's.
            stamp = int(time.time())

            def open_line(which: str) -> websockets.connect:
                return websockets.connect(
                    f"ws://{host}:{port}/{stamp}/{which}",
                    host=there,
                    port=port,
                    open_timeout=OPEN_SECONDS,
                    close_timeout=2,
                    max_size=1 << 18,
                    compression=None,
                )

            async with open_line("SND") as sound, open_line("W/F") as fall:
                self.sound, self.fall = sound, fall
                parts = [
                    asyncio.create_task(part)
                    for part in (self.hear(sound), self.watch(fall), self.time_out())
                ]
                try:
                    # They run until one of them cannot go on.
                    done, _ = await asyncio.wait(parts, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for part in parts:
                        part.cancel()
                    await asyncio.gather(*parts, return_exceptions=True)
                for part in done:
                    if part.exception() is not None:
                        raise part.exception()
        except LetGo as error:
            self.tell("stopped", str(error))
        except RadioError as error:
            self.tell("failed", str(error))
        except (OSError, TimeoutError, websockets.WebSocketException):
            self.tell("failed", "That receiver is not answering. Try another.")
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("radio: the line to a receiver failed")
            self.tell("failed", "The radio stopped unexpectedly.")
        finally:
            self.sound = self.fall = None

    async def time_out(self) -> None:
        """A receiver is shared: let go of it when nobody has touched the
        radio for a long while."""
        while time.monotonic() - self.touched < LISTEN_LIMIT_SECONDS:
            await asyncio.sleep(30)
        raise LetGo("Stopped after an hour without a touch. Tap Listen to go on.")

    async def messages(self, line: websockets.ClientConnection):
        """What a receiver sends, as (kind, the rest), with a word to it
        every second so that it knows somebody is there."""
        await line.send("SET auth t=kiwi p=")
        last = 0.0
        while True:
            try:
                message = await asyncio.wait_for(line.recv(), QUIET_SECONDS)
            except TimeoutError:
                raise RadioError("That receiver has gone quiet. Try another.") from None
            if time.monotonic() - last > KEEPALIVE_SECONDS:
                last = time.monotonic()
                await line.send("SET keepalive")
            if isinstance(message, bytes) and len(message) > 3:
                yield message[:3], message[3:]

    def refused(self, pairs: dict[str, str]) -> None:
        if "too_busy" in pairs:
            raise RadioError("That receiver is full just now. Try another.")
        if "down" in pairs:
            raise RadioError("That receiver is switched off for now.")
        if pairs.get("badp", "0") != "0":
            raise RadioError(
                REFUSALS.get(pairs["badp"], "That receiver is not taking listeners just now.")
            )
        if "inactivity_timeout" in pairs or "ip_limit" in pairs:
            raise RadioError(
                "That receiver's owner limits how long one listener may stay. Try another."
            )

    async def hear(self, line: websockets.ClientConnection) -> None:
        playing = False
        async for kind, body in self.messages(line):
            if kind == b"MSG":
                pairs = said(body)
                self.refused(pairs)
                if "audio_rate" in pairs:
                    self.rate = int(float(pairs["audio_rate"]))
                    await line.send(f"SET AR OK in={self.rate} out=44100")
                if "sample_rate" in pairs:
                    for word in (
                        "SET squelch=0 max=0",
                        "SET genattn=0",
                        "SET gen=0 mix=-1",
                        "SET agc=1 hang=0 thresh=-100 slope=6 decay=1000 manGain=50",
                        "SET compression=0",
                        f"SET ident_user={CALLED}",
                    ):
                        await line.send(word)
                    await self.retune()
            elif kind == b"SND" and len(body) > 7:
                flags = body[0]
                # Bit 0x10 is sound packed in a way that is not asked for.
                if flags & 0x10:
                    continue
                samples = numpy.frombuffer(body[7 : 7 + (len(body) - 7) // 2 * 2], dtype=">i2")
                strength = struct.unpack(">H", body[5:7])[0]
                self.pass_on(
                    SOUND + struct.pack("<H", strength) + samples.astype("<i2").tobytes(), True
                )
                if not playing:
                    playing = True
                    self.tell("playing")

    async def watch(self, line: websockets.ClientConnection) -> None:
        top_zoom, span = 14, float(TOP_KHZ)
        async for kind, body in self.messages(line):
            if kind == b"MSG":
                pairs = said(body)
                self.refused(pairs)
                if "zoom_max" in pairs:
                    top_zoom = int(pairs["zoom_max"])
                if "bandwidth" in pairs:
                    span = float(pairs["bandwidth"]) / 1000
                if "wf_setup" in pairs:
                    for word in (
                        f"SET zoom={self.zoom} cf={self.shown():.3f}",
                        "SET maxdb=0 mindb=-100",
                        f"SET wf_speed={FALL_SPEED}",
                        "SET wf_comp=0",
                    ):
                        await line.send(word)
            elif kind == b"W/F" and len(body) >= 13 + BINS:
                start, flags = struct.unpack("<II", body[1:9])
                zoom = flags & 0xFF
                left = start * span / (BINS << top_zoom)
                self.pass_on(FALL + struct.pack("<Bf", zoom, left) + body[13 : 13 + BINS], False)


class Radio:
    """Every display's listening, and the limit on how many at once."""

    def __init__(self, sources: SourceCache) -> None:
        self.sources = sources
        self.all: set[Listening] = set()

    def listeners(self) -> int:
        return sum(one.line is not None and not one.line.done() for one in self.all)

    async def serve(self, websocket: WebSocket) -> None:
        """One display's connection, from when it opens to when it goes."""
        listening = Listening(self, websocket)
        self.all.add(listening)
        sender = asyncio.create_task(listening.send())
        try:
            while True:
                try:
                    message = json.loads(await websocket.receive_text())
                except ValueError:
                    continue
                if not isinstance(message, dict):
                    continue
                try:
                    if message.get("type") == "tune":
                        await listening.tune(message)
                    elif message.get("type") == "stop":
                        await listening.stop()
                except RadioError as error:
                    listening.tell("failed", str(error))
        except WebSocketDisconnect:
            pass
        finally:
            self.all.discard(listening)
            await listening.hang_up()
            sender.cancel()


# What a broadcast may be: sound, in the forms a browser plays.
SOUND_TYPES = ("audio/mpeg", "audio/aac", "audio/aacp", "audio/ogg", "application/ogg", "audio/mp4")
MAX_PLAYING = 3
MAX_HOPS = 3
# A stream that sends nothing for this long has stopped.
STALL_SECONDS = 30
# A display left playing is let go of in the end, like a receiver.
PLAY_LIMIT_SECONDS = 6 * 3600
PIECE_BYTES = 8192


class Broadcasts:
    """Stations named in the config, fetched for a display as they play."""

    def __init__(self, sources: SourceCache, client: httpx.AsyncClient) -> None:
        self.sources = sources
        self.client = client
        self.playing = 0

    async def open(self, source_name: str, station_id: str) -> tuple[httpx.Response, str]:
        """The station's stream, opened, and what kind of sound it is."""
        source = self.sources.sources.get(source_name)
        if source is None or source.type != "broadcasts":
            raise RadioError("There is no such station.")
        try:
            station = next((one for one in stations_of(source) if one["id"] == station_id), None)
        except SourceError:
            station = None
        if station is None:
            raise RadioError("There is no such station.")
        address = stream_address(station, self.sources.context.variables)
        if address is None:
            raise RadioError("That station has no stream set up.")
        if self.playing >= MAX_PLAYING:
            raise RadioError("Three broadcasts are playing from this server already.")
        for _ in range(MAX_HOPS + 1):
            if not await asyncio.to_thread(is_public, address):
                raise RadioError("That station is not on the public internet.")
            request = self.client.build_request(
                "GET",
                address,
                headers={"User-Agent": "desk-display", "Icy-MetaData": "0"},
                timeout=httpx.Timeout(10, read=STALL_SECONDS),
            )
            try:
                response = await self.client.send(request, stream=True, follow_redirects=False)
            except httpx.HTTPError:
                raise RadioError("That station is not answering just now.") from None
            moved = response.headers.get("location")
            if response.status_code in (301, 302, 303, 307, 308) and moved:
                await response.aclose()
                address = urljoin(address, moved)
                continue
            kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
            if response.status_code != 200 or kind not in SOUND_TYPES:
                await response.aclose()
                raise RadioError("That station is not playing just now.")
            return response, kind
        raise RadioError("That station sends its listeners round in circles.")

    async def sound(self, response: httpx.Response) -> AsyncIterator[bytes]:
        """The stream as it comes, until the display stops taking it."""
        self.playing += 1
        began = time.monotonic()
        try:
            async for piece in response.aiter_raw(PIECE_BYTES):
                yield piece
                if time.monotonic() - began > PLAY_LIMIT_SECONDS:
                    break
        except httpx.HTTPError:
            pass
        finally:
            self.playing -= 1
            await response.aclose()
