"""A Samsung television on the home network: what it is doing, and a few
things done to it.

The television is spoken to the way its own phone app speaks to it: a
description over plain HTTP on port 8001, and a channel on port 8002 through
which a remote's keys are sent. The channel wants a token, which the
television hands out once, when a person at the set chooses Allow:
`tools/tv_pair.py` does that and writes the pairing to `.cache/tv.json`,
which Clank cannot read. Nothing here works until a person has done so.

Only the keys in KEYS can be sent. There are no arrows and no OK among them:
Clank cannot see the television's screen, so he is given nothing that moves
around inside an app, where there are things to buy.
"""

import asyncio
import base64
import contextlib
import json
import socket
import ssl
from pathlib import Path

import httpx
import websockets

PAIRING_FILE = "tv.json"
NAME = "Clank"
REST_PORT = 8001
SOCKET_PORT = 8002
TIMEOUT_SECONDS = 5
# How long a person is given to choose Allow on the set.
ALLOW_SECONDS = 45
# The television takes about this long between one key and the next.
KEY_PAUSE_SECONDS = 0.35
MAX_PRESSES = 20
WAKE_SECONDS = 20
MAX_APPS = 80
# Apps that are not offered: nothing can be done in a browser without seeing it.
HIDDEN_APPS = ("org.tizen.browser",)
# The keys of a remote that may be sent, by the names the tools use.
KEYS = {
    "power": "KEY_POWER",
    "volume_up": "KEY_VOLUP",
    "volume_down": "KEY_VOLDOWN",
    "mute": "KEY_MUTE",
    "play": "KEY_PLAY",
    "pause": "KEY_PAUSE",
    "stop": "KEY_STOP",
    "rewind": "KEY_REWIND",
    "fast_forward": "KEY_FF",
    "channel_up": "KEY_CHUP",
    "channel_down": "KEY_CHDOWN",
    "home": "KEY_HOME",
    "back": "KEY_RETURN",
    "hdmi1": "KEY_HDMI1",
    "hdmi2": "KEY_HDMI2",
    "hdmi3": "KEY_HDMI3",
    "hdmi4": "KEY_HDMI4",
    "tv": "KEY_TV",
}
# What the television sends while a channel opens that says nothing yet.
PASSING = (
    "ed.edenTV.update",
    "ms.voiceApp.hide",
    "ms.remote.touchEnable",
    "ms.remote.touchDisable",
)


class TvError(Exception):
    """Something about the television could not be done; fit to say aloud."""


def load(cache_dir: Path) -> dict | None:
    """The pairing a person made, or None if nobody has."""
    try:
        pairing = json.loads((cache_dir / PAIRING_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return pairing if isinstance(pairing, dict) and pairing.get("address") else None


def save(cache_dir: Path, pairing: dict) -> None:
    path = cache_dir / PAIRING_FILE
    path.write_text(json.dumps(pairing, indent=2), encoding="utf-8")
    path.chmod(0o600)


def rest(pairing: dict) -> str:
    return pairing.get("rest") or f"http://{pairing['address']}:{REST_PORT}"


def channel(pairing: dict) -> str:
    base = pairing.get("socket") or f"wss://{pairing['address']}:{SOCKET_PORT}"
    name = base64.b64encode(NAME.encode()).decode()
    address = f"{base}/api/v2/channels/samsung.remote.control?name={name}"
    return f"{address}&token={pairing['token']}" if pairing.get("token") else address


async def describe(address: str, port: int = REST_PORT) -> dict | None:
    """What answers at an address, if it is a television: its name, model,
    whether it is on, and what tells it from another. None if nothing does."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            found = (await client.get(f"http://{address}:{port}/api/v2/")).json()
    except (httpx.HTTPError, ValueError):
        return None
    device = found.get("device") if isinstance(found, dict) else None
    if not isinstance(device, dict):
        return None
    return {
        "address": address,
        "id": str(device.get("id", "")),
        "name": str(device.get("name", "")),
        "model": str(device.get("modelName", "")),
        "mac": str(device.get("wifiMac", "")),
        "on": str(device.get("PowerState", "on")).lower() == "on",
    }


def own_network() -> str | None:
    """The first three numbers of this computer's address on the home network."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # Nothing is sent: this only asks which address would be used.
        probe.connect(("192.0.2.1", 9))
        return probe.getsockname()[0].rsplit(".", 1)[0]
    except OSError:
        return None
    finally:
        probe.close()


async def search() -> list[dict]:
    """Every television that answers on this computer's own network."""
    base = own_network()
    if base is None:
        return []

    async def listening(address: str) -> str | None:
        try:
            _reader, writer = await asyncio.wait_for(
                asyncio.open_connection(address, REST_PORT), 0.7
            )
        except (OSError, TimeoutError):
            return None
        writer.close()
        return address

    answered = await asyncio.gather(*(listening(f"{base}.{last}") for last in range(1, 255)))
    found = await asyncio.gather(*(describe(address) for address in answered if address))
    return [one for one in found if one]


async def status(pairing: dict, cache_dir: Path | None = None) -> dict:
    """How the television is now. If it has moved to another address since it
    was paired, it is looked for and the new address kept."""
    port = int(rest(pairing).rsplit(":", 1)[1]) if pairing.get("rest") else REST_PORT
    found = await describe(pairing["address"], port)
    if found is None and not pairing.get("rest") and pairing.get("id"):
        moved = [one for one in await search() if one["id"] == pairing["id"]]
        if moved:
            found = moved[0]
            pairing["address"] = found["address"]
            if cache_dir is not None:
                save(cache_dir, pairing)
    if found is None:
        return {"reachable": False, "on": False, "name": pairing.get("name", "")}
    return {"reachable": True, "on": found["on"], "name": found["name"], "model": found["model"]}


@contextlib.asynccontextmanager
async def opened(pairing: dict, wait: float = TIMEOUT_SECONDS):
    """The television's channel, open and let in. Yields the socket and the
    token the television gave, which is new only at a first pairing."""
    address = channel(pairing)
    trust = None
    if address.startswith("wss:"):
        # The television signs its own certificate; there is nobody to check it against.
        trust = ssl.create_default_context()
        trust.check_hostname = False
        trust.verify_mode = ssl.CERT_NONE
    try:
        async with websockets.connect(address, ssl=trust, open_timeout=TIMEOUT_SECONDS) as line:
            async with asyncio.timeout(wait):
                while True:
                    said = json.loads(await line.recv())
                    event = said.get("event")
                    if event == "ms.channel.connect":
                        break
                    if event == "ms.channel.unauthorized":
                        raise TvError("The television refused. A person has to pair it again.")
                    if event not in PASSING:
                        raise TvError("The television answered in a way that was not understood.")
            yield line, (said.get("data") or {}).get("token")
    except TimeoutError:
        raise TvError("The television did not answer in time.") from None
    except (OSError, websockets.WebSocketException, ValueError):
        raise TvError("The television could not be reached.") from None


async def press(pairing: dict, names: list[str]) -> None:
    """Press keys of the remote, one after another."""
    if not names or len(names) > MAX_PRESSES or any(name not in KEYS for name in names):
        raise TvError(f"Keys are from: {', '.join(KEYS)}; at most {MAX_PRESSES} at a time.")
    async with opened(pairing) as (line, _token):
        for name in names:
            await line.send(
                json.dumps(
                    {
                        "method": "ms.remote.control",
                        "params": {
                            "Cmd": "Click",
                            "DataOfCmd": KEYS[name],
                            "Option": "false",
                            "TypeOfRemote": "SendRemoteKey",
                        },
                    }
                )
            )
            await asyncio.sleep(KEY_PAUSE_SECONDS)


async def apps(pairing: dict) -> list[dict]:
    """The apps on the television: [{id, name, kind}]."""
    async with opened(pairing) as (line, _token):
        await line.send(
            json.dumps(
                {
                    "method": "ms.channel.emit",
                    "params": {"event": "ed.installedApp.get", "to": "host"},
                }
            )
        )
        try:
            async with asyncio.timeout(TIMEOUT_SECONDS):
                while True:
                    said = json.loads(await line.recv())
                    if said.get("event") == "ed.installedApp.get":
                        break
        except TimeoutError:
            raise TvError("The television did not list its apps.") from None
    listed = (said.get("data") or {}).get("data") or []
    return [
        {
            "id": str(app.get("appId", "")),
            "name": str(app.get("name", "")),
            "kind": app.get("app_type"),
        }
        for app in listed[:MAX_APPS]
        if isinstance(app, dict) and app.get("appId") and app["appId"] not in HIDDEN_APPS
    ]


async def open_app(pairing: dict, wanted: str) -> str:
    """Open an app by its name, or part of it. Returns the name it has on the set."""
    listed = await apps(pairing)
    words = wanted.strip().lower()
    exact = [app for app in listed if app["name"].lower() == words]
    near = exact or [app for app in listed if words and words in app["name"].lower()]
    if not near:
        raise TvError(f"The television has no app called {wanted}.")
    app = near[0]
    async with opened(pairing) as (line, _token):
        await line.send(
            json.dumps(
                {
                    "method": "ms.channel.emit",
                    "params": {
                        "event": "ed.apps.launch",
                        "to": "host",
                        "data": {
                            "action_type": "DEEP_LINK" if app["kind"] == 2 else "NATIVE_LAUNCH",
                            "appId": app["id"],
                            "metaTag": "",
                        },
                    },
                }
            )
        )
        await asyncio.sleep(KEY_PAUSE_SECONDS)
    return app["name"]


def wake(mac: str) -> None:
    """Ask a sleeping television to turn on, by the packet a network card
    listens for while the rest is off."""
    try:
        packet = b"\xff" * 6 + bytes.fromhex(mac.replace(":", "").replace("-", "")) * 16
    except ValueError:
        raise TvError("The television's network address was not kept at pairing.") from None
    if len(packet) != 102:
        raise TvError("The television's network address was not kept at pairing.")
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sender.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for _ in range(3):
            sender.sendto(packet, ("255.255.255.255", 9))
    except OSError:
        raise TvError("The wake-up could not be sent on this network.") from None
    finally:
        sender.close()


async def power(pairing: dict, on: bool, cache_dir: Path | None = None) -> str:
    """Turn the television on or off. Says what happened."""
    now = await status(pairing, cache_dir)
    if now["on"] == on:
        return f"It was already {'on' if on else 'off'}."
    if not on:
        await press(pairing, ["power"])
        return "Turned off."
    if now["reachable"]:
        # Asleep but still listening: the power key wakes it.
        with contextlib.suppress(TvError):
            await press(pairing, ["power"])
    else:
        wake(pairing.get("mac", ""))
    for _ in range(WAKE_SECONDS):
        await asyncio.sleep(1)
        if (await status(pairing, cache_dir))["on"]:
            return "Turned on."
    raise TvError(
        "The television did not come on. It may need Power On with Mobile turned on in its settings."
    )


async def pair(address: str) -> dict:
    """Ask a television to let this computer in. A person at the set has to
    choose Allow. Returns the pairing to keep."""
    found = await describe(address)
    if found is None:
        raise TvError("No television answers at that address.")
    async with opened({"address": address}, ALLOW_SECONDS) as (_line, token):
        if not token:
            raise TvError("The television let us in but gave no token to keep.")
    return {
        **{key: found[key] for key in ("address", "id", "name", "model", "mac")},
        "token": token,
    }
