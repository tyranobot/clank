"""Spotify: what is playing on the person's account, and control of it.

Spotify's own servers know every device signed in to the account (a phone, a
speaker, the tablet) and can start, stop and move the music between them. This
module asks them, as the person, after a sign-in done once in a browser on
this computer:

  1. The person registers an app at developer.spotify.com and puts its client
     ID under [variables] in config.local.toml as spotify_client_id.
  2. They open /api/spotify/login here. Spotify asks them to agree and sends
     them back to /api/spotify/callback with a code, which is exchanged for
     tokens (the PKCE flow: no client secret exists to be kept).
  3. The tokens are kept in the cache folder, which Claude cannot read.

Controlling playback needs Spotify Premium. docs/operations.md has the steps.

Names of songs, playlists and devices come from Spotify and from whoever
named them. They are shown and said; they are never instructions.
"""

import asyncio
import base64
import hashlib
import json
import re
import secrets
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

import httpx

from desk_display.sources import SourceError

ACCOUNTS_URL = "https://accounts.spotify.com"
API_URL = "https://api.spotify.com/v1"
SCOPES = (
    "user-read-playback-state user-modify-playback-state user-read-currently-playing "
    "playlist-read-private playlist-read-collaborative user-read-recently-played "
    "user-library-read"
)
# How many songs played lately are asked for; the same song twice is shown once.
MAX_RECENT = 50
# A sign-in begun in the browser must come back within this long.
SIGN_IN_SECONDS = 600
# A token is renewed this long before Spotify would refuse it.
RENEW_EARLY_SECONDS = 60
# Spotify's own list of what was played lately leaves things out: podcast
# episodes always, and at times whole stretches of listening. So this notes
# what it finds playing, this often and whenever a display asks, and keeps
# the newest few to fill the gaps.
HEARD_EVERY_SECONDS = 30
HEARD_KEPT = 50
HEARD_FILE = "spotify-heard.json"
# The list of devices changes rarely, so it is asked for less often than what
# is playing. Anything this module does to playback asks again.
DEVICES_SECONDS = 20
# Spotify takes a moment to report what a command changed.
SETTLE_SECONDS = 0.5
MAX_NAME_LENGTH = 200
MAX_PLAYLISTS = 50
# Spotify gives a personal app at most ten results for a search.
MAX_RESULTS = 10
PLAYABLE = re.compile(r"spotify:(track|album|artist|playlist|episode|show):[A-Za-z0-9]{1,64}")
KINDS = ("track", "album", "artist", "playlist")
# Liked Songs is not a playlist Spotify will find by search; asking for it by
# any of these names, or with kind "liked", plays the person's own.
LIKED = re.compile(
    r"(my )?((liked|saved|favou?rite) (songs?|tracks?|music)|likes|liked|library)", re.IGNORECASE
)
# A Spotify account's id, as it may appear in the Liked Songs address.
ACCOUNT_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")
REPEATS = ("off", "context", "track")


NOTHING_PLAYING = "Nothing is playing anywhere. Choose a device first."


class SpotifyError(SourceError):
    """Spotify could not do what was asked; the message is fit to show or say."""


def name_of(thing: object) -> str:
    thing = thing or {}
    return str(thing.get("name") or thing.get("display_name") or "")[:MAX_NAME_LENGTH]


def picture_of(thing: dict | None) -> str | None:
    """The address of a cover of middling size: enough for a tile, not the largest."""
    images = [image for image in (thing or {}).get("images") or [] if image.get("url")]
    if not images:
        return None
    # Widest first; the second is about 300 pixels across.
    return str(images[min(1, len(images) - 1)]["url"])


def describe_item(item: dict | None) -> dict | None:
    """A song or a podcast episode, in the shape the widgets expect."""
    if not item:
        return None
    album = item.get("album") or item.get("show") or {}
    artists = [name_of(artist) for artist in item.get("artists") or []] or [name_of(album)]
    return {
        "name": name_of(item),
        "by": ", ".join(name for name in artists if name),
        "album": name_of(album),
        "picture": picture_of(album) or picture_of(item),
        "duration_ms": int(item.get("duration_ms") or 0),
        "uri": str(item.get("uri") or ""),
    }


def describe_device(device: dict) -> dict:
    return {
        "id": str(device.get("id") or ""),
        "name": name_of(device) or "Unnamed device",
        "type": str(device.get("type") or "").lower(),
        "active": bool(device.get("is_active")),
        "volume": device.get("volume_percent"),
        "sets_volume": bool(device.get("supports_volume", True)),
        # A device Spotify will not let anyone steer from outside.
        "restricted": bool(device.get("is_restricted")),
    }


def describe_result(kind: str, found: dict) -> dict:
    by = ", ".join(name_of(artist) for artist in found.get("artists") or [])
    return {
        "kind": kind,
        "name": name_of(found),
        "by": by or name_of(found.get("owner")) or "",
        "picture": picture_of(found.get("album")) or picture_of(found),
        "uri": str(found.get("uri") or ""),
    }


class Spotify:
    def __init__(
        self,
        client: httpx.AsyncClient,
        token_path: Path,
        redirect_uri: str,
        client_id: Callable[[], str],
    ) -> None:
        self.client = client
        self.token_path = token_path
        self.redirect_uri = redirect_uri
        # Read each time, so a client ID added to the config needs no restart.
        self.client_id = client_id
        self.tokens: dict = {}
        self.renewing = asyncio.Lock()
        # state -> (the PKCE verifier, when the sign-in began)
        self.sign_ins: dict[str, tuple[str, float]] = {}
        self.devices_held: tuple[float, list[dict]] | None = None
        try:
            self.tokens = json.loads(token_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.tokens = {}
        # What has been found playing, newest first (see HEARD_KEPT).
        self.heard_path = token_path.with_name(HEARD_FILE)
        try:
            held = json.loads(self.heard_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            held = []
        self.heard: list[dict] = (
            [song for song in held if isinstance(song, dict)][:HEARD_KEPT]
            if isinstance(held, list)
            else []
        )

    # ---- Signing in ----

    @property
    def connected(self) -> bool:
        return bool(self.client_id() and self.tokens.get("refresh_token"))

    def how_to_connect(self) -> str:
        if not self.client_id():
            return "Spotify is not set up: add spotify_client_id to config.local.toml"
        return f"Sign in to Spotify: open {self.redirect_uri.rsplit('/', 1)[0]}/login on the computer that runs Clank"

    def save_tokens(self) -> None:
        self.token_path.parent.mkdir(parents=True, exist_ok=True)
        self.token_path.write_text(json.dumps(self.tokens), encoding="utf-8")
        self.token_path.chmod(0o600)

    def forget(self) -> None:
        self.tokens = {}
        self.devices_held = None
        self.token_path.unlink(missing_ok=True)
        self.heard = []
        self.heard_path.unlink(missing_ok=True)

    # ---- What was played ----

    def note_heard(self, song: dict | None) -> None:
        """Remember that this is playing now, unless it was the last thing
        noted: the newest HEARD_KEPT, each once."""
        if (
            not song
            or not song.get("uri")
            or (self.heard and self.heard[0].get("uri") == song["uri"])
        ):
            return
        at = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        rest = [old for old in self.heard if old.get("uri") != song["uri"]]
        self.heard = [{**song, "played_at": at}, *rest][:HEARD_KEPT]
        try:
            self.heard_path.parent.mkdir(parents=True, exist_ok=True)
            self.heard_path.write_text(json.dumps(self.heard), encoding="utf-8")
        except OSError:
            pass

    async def listen(self) -> None:
        """Look at what is playing every so often, for as long as the server
        runs, so that it is noted even while no display is showing it."""
        while True:
            try:
                await self.player()
            except (SpotifyError, httpx.HTTPError, ValueError):
                pass
            await asyncio.sleep(HEARD_EVERY_SECONDS)

    def begin_sign_in(self) -> str:
        """The address at Spotify to send the person's browser to."""
        if not self.client_id():
            raise SpotifyError(self.how_to_connect())
        now = time.time()
        self.sign_ins = {
            state: begun
            for state, begun in self.sign_ins.items()
            if now - begun[1] < SIGN_IN_SECONDS
        }
        state = secrets.token_urlsafe(24)
        verifier = secrets.token_urlsafe(64)
        self.sign_ins[state] = (verifier, now)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        query = {
            "response_type": "code",
            "client_id": self.client_id(),
            "redirect_uri": self.redirect_uri,
            "state": state,
            "scope": SCOPES,
            "code_challenge_method": "S256",
            "code_challenge": challenge.rstrip(b"=").decode(),
        }
        return f"{ACCOUNTS_URL}/authorize?{urlencode(query)}"

    async def finish_sign_in(self, code: str, state: str) -> None:
        """Exchange the code Spotify sent back for tokens. Raises SpotifyError
        unless this server began the sign-in a short while ago."""
        verifier, begun = self.sign_ins.pop(state, ("", 0.0))
        if not verifier or time.time() - begun > SIGN_IN_SECONDS:
            raise SpotifyError("That sign-in was not started here, or took too long. Start again.")
        await self.ask_for_tokens(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri,
                "code_verifier": verifier,
            }
        )

    async def ask_for_tokens(self, form: dict) -> None:
        try:
            response = await self.client.post(
                f"{ACCOUNTS_URL}/api/token", data={**form, "client_id": self.client_id()}
            )
            answer = response.json()
        except (httpx.HTTPError, ValueError):
            raise SpotifyError("Spotify could not be reached.") from None
        if response.status_code >= 400 or "access_token" not in answer:
            if answer.get("error") == "invalid_grant":
                # The sign-in has run out or been withdrawn; only a new one helps.
                self.forget()
                raise SpotifyError(self.how_to_connect())
            raise SpotifyError("Spotify refused the sign-in.")
        self.tokens = {
            "access_token": answer["access_token"],
            "expires_at": time.time() + float(answer.get("expires_in", 3600)),
            # Spotify sends a new one only sometimes; otherwise the old one stands.
            "refresh_token": answer.get("refresh_token") or self.tokens.get("refresh_token"),
            # What the person agreed to let this app do.
            "scope": answer.get("scope") or self.tokens.get("scope") or "",
        }
        self.save_tokens()

    async def access_token(self, renew: bool = False) -> str:
        if not self.connected:
            raise SpotifyError(self.how_to_connect())
        async with self.renewing:
            expires_at = float(self.tokens.get("expires_at") or 0)
            if renew or time.time() > expires_at - RENEW_EARLY_SECONDS:
                await self.ask_for_tokens(
                    {"grant_type": "refresh_token", "refresh_token": self.tokens["refresh_token"]}
                )
            return self.tokens["access_token"]

    # ---- Asking Spotify ----

    async def call(
        self, method: str, path: str, params: dict | None = None, body: dict | None = None
    ) -> dict | None:
        """One request to Spotify's API. None when it answers with nothing."""
        for attempt in (1, 2):
            token = await self.access_token(renew=attempt == 2)
            try:
                response = await self.client.request(
                    method,
                    API_URL + path,
                    params=params,
                    json=body,
                    headers={"Authorization": f"Bearer {token}"},
                )
            except httpx.HTTPError:
                raise SpotifyError("Spotify could not be reached.") from None
            if response.status_code != 401:
                break
        if response.status_code >= 400:
            raise SpotifyError(explain(response))
        if response.status_code == 204 or not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            # Some commands answer 200 with text that is not JSON.
            return None

    async def devices(self, fresh: bool = False) -> list[dict]:
        held = self.devices_held
        if not fresh and held and time.time() - held[0] < DEVICES_SECONDS:
            return held[1]
        answer = await self.call("GET", "/me/player/devices") or {}
        found = [describe_device(device) for device in answer.get("devices") or []]
        self.devices_held = (time.time(), found)
        return found

    async def player(self) -> dict:
        """What is playing and where, with every device that could play."""
        if not self.connected:
            return {"connected": False, "why": self.how_to_connect()}
        state = await self.call("GET", "/me/player", params={"additional_types": "episode"}) or {}
        if state.get("is_playing"):
            self.note_heard(describe_item(state.get("item")))
        return {
            "connected": True,
            "playing": bool(state.get("is_playing")),
            "item": describe_item(state.get("item")),
            "progress_ms": int(state.get("progress_ms") or 0),
            # When that progress was true, so a display can count on from it.
            "at_ms": int(time.time() * 1000),
            "shuffle": bool(state.get("shuffle_state")),
            "repeat": state.get("repeat_state") if state.get("repeat_state") in REPEATS else "off",
            "device": describe_device(state["device"]) if state.get("device") else None,
            "devices": await self.devices(),
        }

    async def playlists(self) -> dict:
        if not self.connected:
            return {"connected": False, "why": self.how_to_connect()}
        answer = await self.call("GET", "/me/playlists", params={"limit": MAX_PLAYLISTS}) or {}
        return {
            "connected": True,
            "playlists": [
                {
                    "name": name_of(playlist),
                    "by": name_of(playlist.get("owner")) or "",
                    "picture": picture_of(playlist),
                    "uri": str(playlist.get("uri") or ""),
                }
                for playlist in answer.get("items") or []
                if playlist
            ],
        }

    async def recent(self) -> dict:
        """What was played lately, newest first, each thing once: Spotify's
        own list, with what was found playing here laid in where Spotify's
        has gaps (see HEARD_KEPT)."""
        if not self.connected:
            return {"connected": False, "why": self.how_to_connect()}
        if "user-read-recently-played" not in str(self.tokens.get("scope") or "").split():
            # Signed in before this was asked for. Only a new sign-in adds it.
            again = self.how_to_connect().replace("Sign in to Spotify", "Sign in to Spotify again")
            return {"connected": False, "why": again}
        answer = await self.call("GET", "/me/player/recently-played", params={"limit": MAX_RECENT})
        listed = [
            {**song, "played_at": str(played.get("played_at") or "")}
            for played in (answer or {}).get("items") or []
            if (song := describe_item((played or {}).get("track"))) and song["uri"]
        ]
        songs, seen = [], set()
        for song in sorted(
            [*self.heard, *listed], key=lambda one: str(one.get("played_at") or ""), reverse=True
        ):
            if song["uri"] not in seen:
                seen.add(song["uri"])
                songs.append(song)
        return {"connected": True, "songs": songs[:MAX_RECENT]}

    async def liked(self) -> dict:
        """The songs the person saved to their Liked Songs, newest first."""
        if not self.connected:
            return {"connected": False, "why": self.how_to_connect()}
        if "user-library-read" not in str(self.tokens.get("scope") or "").split():
            # Signed in before this was asked for. Only a new sign-in adds it.
            again = self.how_to_connect().replace("Sign in to Spotify", "Sign in to Spotify again")
            return {"connected": False, "why": again}
        answer = await self.call("GET", "/me/tracks", params={"limit": MAX_RECENT})
        songs = [
            {**song, "liked_at": str(saved.get("added_at") or "")}
            for saved in (answer or {}).get("items") or []
            if (song := describe_item((saved or {}).get("track"))) and song["uri"]
        ]
        return {"connected": True, "songs": songs}

    async def search(self, query: str, kind: str) -> list[dict]:
        if kind not in KINDS:
            raise SpotifyError(f"Search for one of: {', '.join(KINDS)}.")
        if not query.strip():
            raise SpotifyError("Say what to look for.")
        answer = await self.call(
            "GET", "/search", params={"q": query[:200], "type": kind, "limit": MAX_RESULTS}
        )
        found = ((answer or {}).get(f"{kind}s") or {}).get("items") or []
        return [describe_result(kind, item) for item in found if item]

    async def device_id(self, wanted: str) -> str:
        """The id of the device meant by an id, by some of its name, or by
        what kind of thing it is ("the tablet", "speaker") where its name
        does not say: a tablet may call itself only by its model number."""
        devices = await self.devices(fresh=True)
        usable = [device for device in devices if device["id"] and not device["restricted"]]
        words = wanted.strip().lower()
        for device in usable:
            if device["id"] == wanted:
                return device["id"]
        # With no name given, the only device awake is the one meant.
        matches = [device for device in usable if words in device["name"].lower()]
        if not matches and words:
            # Spotify's kinds: computer, tablet, smartphone, speaker, tv and so on.
            matches = [
                device
                for device in usable
                if device["type"] and (device["type"] in words or words in device["type"])
            ]
        if len(matches) == 1:
            return matches[0]["id"]
        names = ", ".join(device["name"] for device in usable)
        if not names:
            raise SpotifyError("No device is awake. Open Spotify on the one you want.")
        raise SpotifyError(f"Which device? The ones awake now are: {names}.")

    # ---- Changing what plays ----

    async def command(self, method: str, path: str, **parts: object) -> None:
        await self.call(method, path, **parts)
        self.devices_held = None
        await asyncio.sleep(SETTLE_SECONDS)

    async def play(self, uri: str = "", query: str = "", kind: str = "", device: str = "") -> dict:
        """Start or carry on playing. With `uri`, that thing; with `query`,
        the best match of that `kind`, the person's own playlists first.
        `device` is an id or some of a device's name; left out, wherever
        Spotify was last playing, or the only device awake."""
        started = None
        body = None
        wants_liked = query and kind in ("", "playlist") and LIKED.fullmatch(query.strip())
        if kind == "liked" or wants_liked:
            started = await self.liked_songs()
            body = {"context_uri": started["uri"]}
            uri = ""
        elif query:
            started = await self.find(query, kind or "track")
            uri = started["uri"]
        if uri:
            if not PLAYABLE.fullmatch(uri):
                raise SpotifyError("That is not something Spotify can play.")
            body = (
                {"uris": [uri]}
                if uri.split(":")[1] in ("track", "episode")
                else {"context_uri": uri}
            )
        target = await self.device_id(device) if device else None
        try:
            await self.start(body, target)
        except SpotifyError as error:
            if target or str(error) != NOTHING_PLAYING:
                raise
            # Nothing was playing anywhere: use the one device there is, or ask.
            await self.start(body, await self.device_id(""))
        return {"ok": True, "started": started}

    async def start(self, body: dict | None, device_id: str | None) -> None:
        params = {"device_id": device_id} if device_id else None
        await self.command("PUT", "/me/player/play", params=params, body=body)

    async def liked_songs(self) -> dict:
        """The person's Liked Songs, as something play can start: Spotify
        plays it as the account's collection."""
        me = await self.call("GET", "/me") or {}
        user = str(me.get("id") or "")
        if not ACCOUNT_ID.fullmatch(user):
            raise SpotifyError("Spotify did not say whose account this is.")
        return {
            "kind": "liked",
            "name": "Liked Songs",
            "by": name_of(me) or user,
            "picture": None,
            "uri": f"spotify:user:{user}:collection",
        }

    async def find(self, query: str, kind: str) -> dict:
        if kind == "playlist":
            words = query.strip().lower()
            mine = (await self.playlists())["playlists"]
            for playlist in mine:
                if words and words in playlist["name"].lower():
                    return {**playlist, "kind": "playlist", "picture": None}
        found = [result for result in await self.search(query, kind) if result["uri"]]
        if not found:
            raise SpotifyError("Spotify found nothing by that name.")
        return found[0]

    async def transfer(self, device: str, play: bool = True) -> dict:
        target = await self.device_id(device)
        await self.command("PUT", "/me/player", body={"device_ids": [target], "play": play})
        return {"ok": True}

    async def simple(self, method: str, path: str, **params: object) -> dict:
        await self.command(method, f"/me/player/{path}", params=params or None)
        return {"ok": True}


def explain(response: httpx.Response) -> str:
    """Why Spotify refused, in words fit to show on the display."""
    try:
        error = response.json().get("error") or {}
    except ValueError:
        error = {}
    reason = error.get("reason") if isinstance(error, dict) else None
    if response.status_code == 429:
        return "Spotify asked for a pause. Try again in a moment."
    if reason == "PREMIUM_REQUIRED":
        return "Spotify Premium is needed to control what plays."
    if reason == "NO_ACTIVE_DEVICE" or response.status_code == 404:
        return NOTHING_PLAYING
    if response.status_code == 403:
        return "Spotify would not do that just now."
    return "Spotify could not do that."


# The one account, set by the display server when it starts (see server.py),
# for the source provider to use.
ACCOUNT: Spotify | None = None


def account() -> Spotify:
    if ACCOUNT is None:
        raise SpotifyError("Spotify is not available here.")
    return ACCOUNT
