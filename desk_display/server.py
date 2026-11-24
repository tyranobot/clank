"""Display server: serves the client page and dashboards, pushes changes over WebSocket."""

import asyncio
import collections
import contextlib
import gzip
import ipaddress
import json
import logging
import os
import re
import secrets
import sys
import time
from dataclasses import asdict, replace
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import numpy
from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket, WebSocketDisconnect
from watchfiles import awatch

from desk_display import housekeeping, savepoints, spotify
from desk_display.alarms import AlarmClock, AlarmError
from desk_display.alerts import LEVELS, Alerts
from desk_display.config import Settings, load_settings
from desk_display.dashboards import (
    change_alert,
    dashboard_path,
    is_valid_name,
    list_dashboards,
    read_layout,
    save_layout,
    trash_dashboard,
    write_order,
)
from desk_display.providers import PROVIDERS
from desk_display.providers.web import run_declared
from desk_display.screen import Screen, View, clamp_side
from desk_display.sources import FetchContext, SourceCache, SourceError
from desk_display.sun import is_night
from desk_display.voice import VoiceAssistant
from desk_display.wake import Ear, WakeModels
from desk_display.wake import to_wav as wake_wav

NO_CACHE = {"Cache-Control": "no-cache"}
# How many of the alerts raised lately the status file lists for Clank.
ALERTS_IN_STATUS = 10
PACKAGE_DIR = Path(__file__).resolve().parent
RESTART_CHECK_TIMEOUT_SECONDS = 60
MAX_CLIENT_LOG_LENGTH = 500
# How many of the displays' latest problem reports are kept on file for Claude.
CLIENT_PROBLEMS_KEPT = 20
# What a drawing found wrong with a dashboard: the latest for each of this
# many dashboards, each finding cut to a line.
CHECKS_KEPT = 60
CHECK_FINDINGS = 30
CHECK_TEXT = 300
# How smoothly each dashboard runs on each display, by the display's own
# count: the latest for this many pairs of the two.
PACE_KEPT = 80
MAX_SCREEN_REPORT_BYTES = 200_000
# The size a dashboard is drawn at when a device does not say how big it is.
DEFAULT_VIEW = (1280, 800)
MAX_WAIT_MS = 10_000
# What a display inside Clank's Android app may be asked to do, and how long
# it has to answer.
SHELL_ACTIONS = (
    "list_apps",
    "open_app",
    "open_link",
    "link_apps",
    "search_app",
    "app_look",
    "app_tap",
    "app_type",
    "app_scroll",
    "app_back",
    "app_picture",
    "app_touch",
)
SHELL_TIMEOUT_SECONDS = 8
# The tablet app's own service asks for requests like this: each ask waits up
# to this long for one, and the service counts as there while it has asked
# within the second figure.
# How often displays are told the server is still here (see beat()).
BEAT_SECONDS = 20
# How much a request to show a dashboard may say about what to pick there.
SHOW_TEXT = 200
SHOW_VALUES = 20
COURIER_WAIT_SECONDS = 25
COURIER_ALIVE_SECONDS = 45
SHELL_APP_FILE = "clank.apk"
GZIP_OVER_BYTES = 2000
MAX_TYPED_LENGTH = 2000
# What speech recognition makes of "Hey Clank" at the start of a request. It
# often mishears the name ("Hey, Clink", "Hey Plank", "Hey, Glenn"), so this is
# loose: "hey" and then a word that begins the way Clank does.
WAKE_WORDS = re.compile(r"\bh[ae]y\b[ ,.!?]*[ckgfpb]l[aeiy]\w*", re.IGNORECASE)
# Written beside the config: what the running server has loaded and what is
# failing. Claude cannot ask the server anything, but it can read this.
STATUS_FILE = "server-status.json"
# uvicorn's own logger, so client reports land in the same log as requests.
log = logging.getLogger("uvicorn.error")
# Long enough for the reply to a restart request to reach the browser first.
RESTART_DELAY_SECONDS = 0.5
CLIENT_ASSET_PATTERN = re.compile(r'(src|href)="(/client/[^"?]+)"')


def client_version(client_dir: Path) -> str:
    """Changes whenever any client file changes."""
    return str(max(path.stat().st_mtime_ns for path in client_dir.rglob("*") if path.is_file()))


# The files only the shell page uses. A change to one of these means the
# whole display must load again; a change to anything else under client/ (a
# widget, the board, the kit) only means its dashboards must.
SHELL_FILES = ("index.html", "client.js", "client.css", "type.css", "palette.css")
SHELL_ONLY_FILES = ("index.html", "client.js", "client.css")


def shell_version(client_dir: Path) -> str:
    return str(max((client_dir / name).stat().st_mtime_ns for name in SHELL_FILES))


def board_version(client_dir: Path) -> str:
    """Changes whenever a file the dashboards are made of changes."""
    return str(
        max(
            path.stat().st_mtime_ns
            for path in client_dir.rglob("*")
            if path.is_file() and path.name not in SHELL_ONLY_FILES
        )
    )


def render_page(client_dir: Path, name: str) -> HTMLResponse:
    """A client page with the client version added to its script and style URLs,
    so a browser can never pair it with older copies of those files."""
    version = client_version(client_dir)
    html = (client_dir / name).read_text(encoding="utf-8")
    html = CLIENT_ASSET_PATTERN.sub(rf'\1="\2?c={version}"', html)
    return HTMLResponse(html, headers=NO_CACHE)


class Hub:
    """The set of connected display clients."""

    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()

    async def broadcast(self, message: dict) -> None:
        for client in list(self.clients):
            try:
                await client.send_json(message)
            except (WebSocketDisconnect, RuntimeError):
                self.clients.discard(client)


class RevalidatedStaticFiles(StaticFiles):
    """Static files the browser must check before reusing, so an edit shows on the next load."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


class ClientFilter:
    """Refuses HTTP and WebSocket clients whose address is not on the allowed list."""

    def __init__(self, app: ASGIApp, allowed: list[str]) -> None:
        self.app = app
        self.networks = [ipaddress.ip_network(item) for item in allowed]

    def is_allowed(self, scope: Scope) -> bool:
        if not self.networks:
            return True
        client = scope.get("client")
        if client is None:
            return False
        try:
            address = ipaddress.ip_address(client[0])
        except ValueError:
            return False
        return any(address in network for network in self.networks)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or self.is_allowed(scope):
            await self.app(scope, receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            await PlainTextResponse("Forbidden", status_code=403)(scope, receive, send)


def create_http_client(settings: Settings) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        headers={"User-Agent": settings.user_agent},
        timeout=settings.http_timeout_seconds,
        follow_redirects=True,
    )


def json_error(message: str, status_code: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status_code, headers=NO_CACHE)


def require_own_page(request: Request) -> None:
    """Raise HTTPException unless the request comes from one of our own pages,
    so other websites open in the same browser cannot change or trigger anything."""
    origin = request.headers.get("origin")
    # Behind an HTTPS proxy (tailscale serve) the page's host arrives as X-Forwarded-Host.
    own_hosts = {request.headers.get("host"), request.headers.get("x-forwarded-host")}
    if origin is not None and urlsplit(origin).netloc not in own_hosts:
        raise HTTPException(status_code=403, detail="Cross-origin requests are not allowed")


async def read_json_body(request: Request) -> dict:
    """The JSON object sent with a change request made by one of our own pages.

    Raises HTTPException otherwise. A JSON content type cannot be sent across
    origins without the browser asking first, which this server never allows.
    """
    require_own_page(request)
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(status_code=415, detail="Send JSON")
    try:
        body = json.loads(await request.body() or b"{}")
    except ValueError:
        raise HTTPException(status_code=400, detail="Body is not valid JSON") from None
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Body must be a JSON object")
    return body


def server_files(settings: Settings) -> list[Path]:
    """The files this process was built from: its code and its config."""
    files = [*PACKAGE_DIR.rglob("*.py"), settings.config_path]
    if settings.local_config_path.is_file():
        files.append(settings.local_config_path)
    return files


def create_app(settings: Settings, http_client: httpx.AsyncClient | None = None) -> Starlette:
    hub = Hub()
    started_at = time.time()
    http_client = http_client or create_http_client(settings)
    source_cache = SourceCache(
        settings.sources,
        PROVIDERS,
        FetchContext(client=http_client, variables=settings.variables),
        settings.cache_dir,
    )

    # Spotify sends a sign-in back to an address on this computer itself,
    # which it allows over plain http and which no other device can reach.
    spotify.ACCOUNT = spotify.Spotify(
        http_client,
        settings.cache_dir / "spotify-account.json",
        f"http://127.0.0.1:{settings.port}/api/spotify/callback",
        lambda: str(source_cache.context.variables.get("spotify_client_id") or ""),
    )

    # Questions put to displays that are waiting for an answer, by id.
    shell_answers: dict[str, asyncio.Future] = {}
    # The tablet app's service: when it last asked for work, and what is waiting for it.
    courier: dict = {"seen": 0.0, "asks": asyncio.Queue()}

    async def source_refreshed(name: str, fetched_at: float, changed: bool) -> None:
        """A source was fetched again in the background: tell the displays. If
        the data changed they fetch it and redraw now, rather than when each
        widget next asks; if not, they only note that it is still current."""
        write_status()
        await hub.broadcast(
            {"type": "source", "name": name, "fetched_at": fetched_at, "changed": changed}
        )

    source_cache.refreshed = source_refreshed
    source_cache.declared_actions = run_declared

    async def alarms_changed() -> None:
        await hub.broadcast({"type": "alarms", "alarms": alarm_clock.describe()})

    alarm_clock = AlarmClock(settings.cache_dir / "alarms.json", alarms_changed)

    def alerts_message(raised: dict | None = None) -> dict:
        return {"type": "alerts", "open": alerts.opened(), "raised": raised}

    async def alert_raised(raised: dict | None) -> None:
        """An alert was raised, or the ones still open changed: tell the
        displays, and Clank, who reads the status file."""
        write_status()
        await hub.broadcast(alerts_message(raised))

    alerts = Alerts(
        settings.dashboards_dir, source_cache.get, lambda: source_cache.sources, alert_raised
    )

    assistant = VoiceAssistant(
        settings.voice, http_client, settings.cache_dir / "voice-session.json"
    )

    wake_models = WakeModels(settings.wake)
    # display address -> the last half minute its microphone sent (debug only)
    recent_sound: dict[str, collections.deque[bytes]] = {}

    screen = Screen(
        settings.screen,
        f"http://{settings.hosts[0]}:{settings.port}",
        settings.config_path.parent,
        settings.cache_dir / "screen-browser",
    )
    # So the screen can tell whether a display is showing the latest files.
    screen.code_version = lambda: board_version(settings.client_dir)
    screen.dashboards_dir = settings.dashboards_dir
    status_path = settings.config_path.parent / STATUS_FILE
    # When the config on disk was last taken up in full: at start, and again
    # whenever a reload finds that only sources and variables have changed.
    config_applied_at = started_at

    def config_files() -> list[Path]:
        return [
            path for path in (settings.config_path, settings.local_config_path) if path.is_file()
        ]

    def restart_needed() -> bool:
        return any(path.stat().st_mtime > started_at for path in PACKAGE_DIR.rglob("*.py")) or any(
            path.stat().st_mtime > config_applied_at for path in config_files()
        )

    written_status: dict = {}
    client_problems: collections.deque[dict] = collections.deque(maxlen=CLIENT_PROBLEMS_KEPT)
    checks: dict[str, dict] = {}
    pace: dict[tuple[str, str], dict] = {}

    def write_status() -> None:
        status = {
            "started": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(started_at)),
            "note": "Sources in config.toml are loaded at start and by the reload_sources tool.",
            "sources_loaded": sorted(source_cache.sources),
            "sources_failing": dict(source_cache.problems),
            # What displays have reported going wrong on them, latest last:
            # script errors in widgets, refused sound, failed requests.
            "client_problems": list(client_problems),
            # How each dashboard runs on each real display, slowest first: the
            # worst stall in its last minute on screen there, and how much of
            # that minute it spent stalled. A stall is the display doing
            # nothing else for that long; over 100 ms can be felt.
            "display_pace": sorted(pace.values(), key=lambda one: -one["worst_stall_ms"]),
            # Alerts the dashboards raised lately, latest first, and the rules
            # that cannot be watched and why.
            "alerts_raised": [
                {
                    "at": time.strftime("%Y-%m-%d %H:%M", time.localtime(one["at"])),
                    "dashboard": one["dashboard"],
                    "alert": one["id"],
                    "said": one["text"],
                }
                for one in list(alerts.recent)[: -ALERTS_IN_STATUS - 1 : -1]
            ],
            "alert_problems": dict(alerts.problems),
        }
        if status != written_status:
            written_status.clear()
            written_status.update(status)
            status_path.write_text(json.dumps(status, indent=2) + "\n", encoding="utf-8")

    write_status()

    def dashboards_message() -> dict:
        dashboards = list_dashboards(settings.dashboards_dir, settings.first_dashboard)
        return {
            "type": "dashboards",
            "dashboards": [asdict(item) for item in dashboards],
            # Clients reload themselves when this changes.
            "client_version": client_version(settings.client_dir),
            # The same, told apart: the shell's own files, which need the whole
            # display loaded again, and the dashboards' files, which need only
            # the dashboards loaded again and so can be taken at once.
            "shell_version": shell_version(settings.client_dir),
            "board_version": board_version(settings.client_dir),
            # Changes when the server restarts; clients reload then too, since
            # what they learned from the old one (its sources) may be out of date.
            "server_started": started_at,
            # The server's code or config changed since it started; clients
            # offer a Restart button, and a person decides when to press it.
            "restart_needed": restart_needed(),
        }

    async def index(request: Request) -> HTMLResponse:
        return render_page(settings.client_dir, "index.html")

    async def board(request: Request) -> HTMLResponse:
        return render_page(settings.client_dir, "board.html")

    async def dashboard_page(request: Request) -> FileResponse:
        path = dashboard_path(settings.dashboards_dir, request.path_params["name"], ".html")
        if path is None:
            raise HTTPException(status_code=404)
        return FileResponse(path, headers=NO_CACHE)

    async def dashboards_api(request: Request) -> JSONResponse:
        return JSONResponse(dashboards_message(), headers=NO_CACHE)

    async def layout_api(request: Request) -> JSONResponse | FileResponse:
        name = request.path_params["name"]
        if not is_valid_name(name):
            return json_error("Dashboard names use lowercase letters, digits, - and _", 400)
        if request.method == "GET":
            # The layout's own file alone, for checking what has been put in
            # it; or, as a display wants it, with what its widgets keep laid over.
            if request.query_params.get("shared"):
                path = dashboard_path(settings.dashboards_dir, name, ".json")
                if path is None:
                    return json_error("No such layout", 404)
                return FileResponse(path, media_type="application/json", headers=NO_CACHE)
            layout = read_layout(settings.dashboards_dir, name)
            if layout is None:
                return json_error("No such layout", 404)
            return JSONResponse(layout, headers=NO_CACHE)
        body = await read_json_body(request)
        if request.method == "DELETE":
            if not trash_dashboard(settings.dashboards_dir, name):
                return json_error("No such dashboard", 404)
            return JSONResponse({"ok": True})
        if dashboard_path(settings.dashboards_dir, name, ".html") is not None:
            return json_error("A page with that name already exists", 409)
        try:
            # A display says which settings are its widgets' own to keep.
            save_layout(settings.dashboards_dir, name, body, body.pop("personal", None))
        except ValueError as error:
            return json_error(str(error), 400)
        return JSONResponse({"ok": True})

    async def order_api(request: Request) -> JSONResponse:
        """Put the dashboards in a new order, on every display."""
        body = await read_json_body(request)
        names = body.get("order")
        if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
            return json_error("Send the dashboards' names as a list called order", 400)
        kept = write_order(settings.dashboards_dir, names)
        await hub.broadcast(dashboards_message())
        return JSONResponse({"ok": True, "order": kept}, headers=NO_CACHE)

    async def alerts_api(request: Request) -> JSONResponse:
        """Every dashboard's alerts, the ones raised and not yet looked at,
        and the ones raised lately. PUT pauses them all, or lets them go on."""
        if request.method == "PUT":
            body = await read_json_body(request)
            if not isinstance(body.get("paused"), bool):
                return json_error("Send paused as true or false", 400)
            alerts.pause(body["paused"])
        return JSONResponse(alerts.describe(), headers=NO_CACHE)

    async def alert_api(request: Request) -> JSONResponse:
        """Set how loudly one alert is raised ({"do": ...}), or take it away."""
        name, alert_id = request.path_params["name"], request.path_params["alert"]
        do = None
        if request.method == "PUT":
            do = (await read_json_body(request)).get("do")
            if do not in LEVELS:
                return json_error(f"do is one of {', '.join(LEVELS)}", 400)
        else:
            require_own_page(request)
        try:
            found = change_alert(settings.dashboards_dir, name, alert_id, do)
        except ValueError as error:
            return json_error(str(error), 400)
        if not found:
            return json_error("No such alert", 404)
        return JSONResponse(alerts.describe(), headers=NO_CACHE)

    async def alert_try(request: Request) -> JSONResponse:
        """How one alert stands right now; with {"show": true} the displays
        are sent it, so a person can see what it will look like."""
        body = await read_json_body(request)
        try:
            found = await alerts.try_out(
                request.path_params["name"], request.path_params["alert"], body.get("show") is True
            )
        except KeyError:
            return json_error("No such alert, or its layout is not valid", 404)
        return JSONResponse(found, headers=NO_CACHE)

    async def alerts_seen(request: Request) -> JSONResponse:
        """A display is showing this dashboard to somebody."""
        body = await read_json_body(request)
        await alerts.seen(str(body.get("dashboard", "")))
        return JSONResponse({"ok": True}, headers=NO_CACHE)

    async def sources_api(request: Request) -> JSONResponse:
        return JSONResponse({"sources": source_cache.describe()}, headers=NO_CACHE)

    async def source_data(request: Request) -> JSONResponse:
        try:
            payload = await source_cache.get(
                request.path_params["name"], dict(request.query_params)
            )
        except KeyError:
            return json_error("Unknown source", 404)
        except SourceError as error:
            write_status()
            return json_error(str(error), 503)
        write_status()
        body = json.dumps(payload, separators=(",", ":")).encode()
        headers = {**NO_CACHE, "Vary": "Accept-Encoding"}
        # Scoreboards and feeds run to hundreds of kilobytes and shrink tenfold.
        if len(body) > GZIP_OVER_BYTES and "gzip" in request.headers.get("accept-encoding", ""):
            body = await asyncio.to_thread(gzip.compress, body, 5)
            headers["Content-Encoding"] = "gzip"
        return Response(body, media_type="application/json", headers=headers)

    async def source_action(request: Request) -> JSONResponse:
        params = await read_json_body(request)
        try:
            result = await source_cache.run_action(
                request.path_params["name"], request.path_params["action"], params
            )
        except KeyError:
            return json_error("Unknown source or action", 404)
        except SourceError as error:
            return json_error(str(error), 400)
        return JSONResponse(result, headers=NO_CACHE)

    async def reload_sources(request: Request) -> JSONResponse:
        """Take up the sources and variables now in the config, without a
        restart. Anything else that changed in the config still waits for one."""
        nonlocal config_applied_at
        await read_json_body(request)
        read_at = time.time()
        try:
            fresh = load_settings(settings.config_path)
            changes = source_cache.replace(fresh.sources, fresh.variables)
        except Exception as error:  # noqa: BLE001 - a config can be wrong in many ways
            return json_error(f"The config could not be loaded: {error}", 400)
        rest_unchanged = (
            replace(fresh, sources=settings.sources, variables=settings.variables) == settings
        )
        if rest_unchanged:
            config_applied_at = read_at
        write_status()
        await hub.broadcast(dashboards_message())
        return JSONResponse({**changes, "restart_still_needed": restart_needed()}, headers=NO_CACHE)

    async def show_dashboard(request: Request) -> JSONResponse:
        """Bring a dashboard into view on every display."""
        body = await read_json_body(request)
        name = str(body.get("dashboard", ""))
        known = {
            item.name for item in list_dashboards(settings.dashboards_dir, settings.first_dashboard)
        }
        if name not in known:
            return json_error("No such dashboard", 404)
        # With a widget's id, that widget fills the screen; without, none does.
        widget = body.get("widget")
        # A tab to open there, and values to pick ({"team": "PIT"}).
        tab = body.get("tab")
        values = body.get("values")
        picked = {
            str(topic)[:SHOW_TEXT]: str(value)[:SHOW_TEXT]
            for topic, value in (values.items() if isinstance(values, dict) else [])
            if isinstance(value, (str, int, float))
        }
        await hub.broadcast(
            {
                "type": "show",
                "name": name,
                "widget": widget if isinstance(widget, str) else None,
                "tab": tab[:SHOW_TEXT] if isinstance(tab, str) else None,
                "values": dict(list(picked.items())[:SHOW_VALUES]),
            }
        )
        return JSONResponse({"ok": True}, headers=NO_CACHE)

    async def alarms_api(request: Request) -> JSONResponse:
        """The alarms and timers that are set; POST adds one. `at` is a moment
        in seconds since 1970, or `in_seconds` a length of time from now."""
        if request.method == "POST":
            body = await read_json_body(request)
            try:
                if "in_seconds" in body:
                    at = time.time() + float(body["in_seconds"])
                else:
                    at = float(body["at"])
                alarm = await alarm_clock.add(
                    at,
                    str(body.get("label", "")),
                    str(body.get("repeat", "")),
                    str(body.get("kind", "alarm")),
                )
            except AlarmError as error:
                return json_error(str(error), 400)
            except (KeyError, TypeError, ValueError):
                return json_error("An alarm needs a time", 400)
            return JSONResponse({"set": alarm_clock.describe_one(alarm)}, headers=NO_CACHE)
        return JSONResponse({"alarms": alarm_clock.describe()}, headers=NO_CACHE)

    async def alarm_cancel(request: Request) -> JSONResponse:
        await read_json_body(request)
        if not await alarm_clock.cancel(request.path_params["alarm_id"]):
            return json_error("There is no such alarm", 404)
        return JSONResponse({"ok": True}, headers=NO_CACHE)

    async def alarms_stop(request: Request) -> JSONResponse:
        """Silence whatever is ringing; with snooze_minutes, to ring again."""
        body = await read_json_body(request)
        try:
            snooze = max(float(body.get("snooze_minutes") or 0), 0)
        except (TypeError, ValueError):
            snooze = 0
        stopped = await alarm_clock.stop(snooze)
        return JSONResponse(
            {"stopped": [alarm["label"] or alarm["kind"] for alarm in stopped]}, headers=NO_CACHE
        )

    async def spotify_login(request: Request) -> Response:
        """Begin signing in to Spotify, in a browser on this computer: it is
        sent to Spotify, and comes back to spotify_callback."""
        # A browser on another device would be sent back by Spotify to an
        # address that is not this computer.
        here = request.client is not None and request.client.host == "127.0.0.1"
        if not here or request.url.hostname != "127.0.0.1":
            return PlainTextResponse(
                f"Open http://127.0.0.1:{settings.port}/api/spotify/login in a browser on the "
                "computer that runs Clank.",
                status_code=400,
            )
        try:
            return RedirectResponse(spotify.ACCOUNT.begin_sign_in(), headers=NO_CACHE)
        except spotify.SpotifyError as error:
            return PlainTextResponse(str(error), status_code=400)

    async def spotify_callback(request: Request) -> Response:
        code = request.query_params.get("code", "")
        state = request.query_params.get("state", "")
        if not code:
            return PlainTextResponse("Spotify was not connected: the sign-in was refused.", 400)
        try:
            await spotify.ACCOUNT.finish_sign_in(code, state)
        except spotify.SpotifyError as error:
            return PlainTextResponse(str(error), status_code=400)
        # What the displays hold says "not connected"; have them ask again.
        for source in source_cache.sources.values():
            if source.type == "spotify":
                source_cache.forget(source.name)
        return PlainTextResponse("Spotify is connected. You can close this page.")

    async def shell_ask(request: Request) -> JSONResponse:
        """Ask the tablet itself to do something: list its apps, open one, open
        a link, or look at and press what is on screen in an app it allows.
        Clank's Android app does it, and answers at /api/shell/answer; the
        first answer is the one used.

        The app's service takes the request if it is there (it asks at
        /api/shell/next), because Android keeps it running while another app
        is in front. Otherwise the display's page does, which can open apps
        but cannot see or press inside them."""
        body = await read_json_body(request)
        action = body.get("action")
        if action not in SHELL_ACTIONS:
            return json_error("Unknown action", 400)
        by_service = time.time() - courier["seen"] < COURIER_ALIVE_SECONDS
        if action.startswith("app_") and not by_service:
            return json_error(
                "Tapping inside apps is not on. On the tablet it is in Settings, under "
                "Accessibility, Installed apps, Clank; the Clank app may also need updating.",
                503,
            )
        ask_id = secrets.token_hex(6)
        answer = asyncio.get_running_loop().create_future()
        shell_answers[ask_id] = answer
        if by_service:
            courier["asks"].put_nowait({"id": ask_id, **body})
        else:
            await hub.broadcast({"type": "shell", "id": ask_id, **body})
        try:
            result = await asyncio.wait_for(answer, SHELL_TIMEOUT_SECONDS)
        except TimeoutError:
            return json_error(
                "No display running Clank's Android app answered. In a browser, "
                "Clank cannot reach other apps.",
                503,
            )
        finally:
            shell_answers.pop(ask_id, None)
        return JSONResponse({"result": result}, headers=NO_CACHE)

    async def shell_next(request: Request) -> Response:
        """The tablet app's service asking what there is to do. Answers with
        the next request as soon as there is one, or with nothing after a
        while, and the service asks again."""
        courier["seen"] = time.time()
        try:
            while True:
                ask = await asyncio.wait_for(courier["asks"].get(), COURIER_WAIT_SECONDS)
                # One nobody is waiting on any more is not worth doing.
                if ask["id"] in shell_answers:
                    return JSONResponse(ask, headers=NO_CACHE)
        except TimeoutError:
            return Response(status_code=204, headers=NO_CACHE)
        finally:
            courier["seen"] = time.time()

    async def shell_answer(request: Request) -> JSONResponse:
        body = await read_json_body(request)
        waiting = shell_answers.get(str(body.get("id")))
        if waiting is not None and not waiting.done():
            waiting.set_result(body.get("result"))
        return JSONResponse({"ok": True}, headers=NO_CACHE)

    async def shell_app(request: Request) -> FileResponse:
        """Clank's Android app, once it has been built and copied to the cache
        folder (see android/README.md), for a tablet to download and install."""
        path = settings.cache_dir / SHELL_APP_FILE
        if not path.is_file():
            raise HTTPException(status_code=404)
        return FileResponse(
            path, media_type="application/vnd.android.package-archive", filename=SHELL_APP_FILE
        )

    async def ambient(request: Request) -> JSONResponse:
        """Whether displays should be dimmed now, and by how much."""
        return JSONResponse(
            {"night": is_night(source_cache.context.variables), "dim": settings.night_dim},
            headers=NO_CACHE,
        )

    async def voice_status(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "enabled": settings.voice.enabled,
                # Whether a display may send its microphone to /ws/listen.
                "wake": settings.wake.enabled,
                "wake_phrase": settings.wake.phrase,
            },
            headers=NO_CACHE,
        )

    async def voice_turn(request: Request) -> StreamingResponse:
        """One spoken exchange. The body is the recording; the reply is a stream of
        JSON lines: transcript, text deltas, audio per sentence, then done."""
        require_own_page(request)
        if not settings.voice.enabled:
            raise HTTPException(status_code=404)
        if not request.headers.get("content-type", "").startswith("audio/"):
            raise HTTPException(status_code=415, detail="Send audio")
        recording = await request.body()
        if len(recording) > settings.voice.max_recording_bytes:
            raise HTTPException(status_code=413, detail="Recording is too long")
        # So that whatever this request changes can be undone by a later one.
        with contextlib.suppress(OSError):
            savepoints.take(settings)
        query = request.query_params
        if is_valid_name(query.get("dashboard", "")):
            # Put what this device is looking at on file for Claude.
            screen.look(
                View(
                    client=request.client.host if request.client else "unknown",
                    dashboard=query["dashboard"],
                    width=clamp_side(query.get("width"), DEFAULT_VIEW[0]),
                    height=clamp_side(query.get("height"), DEFAULT_VIEW[1]),
                )
            )

        async def events():
            dashboard = request.query_params.get("dashboard")
            # The display has Clank's voice turned off: nothing is spoken.
            quiet = request.query_params.get("quiet") == "1"
            async for event in assistant.turn_with_notices(recording, dashboard, quiet=quiet):
                yield json.dumps(event) + "\n"

        return StreamingResponse(events(), media_type="application/x-ndjson", headers=NO_CACHE)

    async def voice_conversation(request: Request) -> JSONResponse:
        """The conversation with Clank in progress, so a display can show it
        again after its panel was closed, and when it will be forgotten."""
        return JSONResponse(
            {**assistant.conversation(), "busy": assistant.lock.locked()}, headers=NO_CACHE
        )

    async def voice_text(request: Request) -> StreamingResponse:
        """One typed exchange, for when nobody can speak or listen. The body is
        JSON: the text, and the dashboard on screen with its size. The reply is
        the same stream of JSON lines as a spoken turn, with no audio."""
        body = await read_json_body(request)
        if not settings.voice.enabled:
            raise HTTPException(status_code=404)
        text = str(body.get("text", "")).strip()[:MAX_TYPED_LENGTH]
        if not text:
            raise HTTPException(status_code=400, detail="Nothing was typed")
        with contextlib.suppress(OSError):
            savepoints.take(settings)
        dashboard = body.get("dashboard")
        if isinstance(dashboard, str) and is_valid_name(dashboard):
            screen.look(
                View(
                    client=request.client.host if request.client else "unknown",
                    dashboard=dashboard,
                    width=clamp_side(body.get("width"), DEFAULT_VIEW[0]),
                    height=clamp_side(body.get("height"), DEFAULT_VIEW[1]),
                )
            )
        else:
            dashboard = None

        async def events():
            async for event in assistant.turn_with_notices(b"", dashboard, typed=text):
                yield json.dumps(event) + "\n"

        return StreamingResponse(events(), media_type="application/x-ndjson", headers=NO_CACHE)

    async def check_new_version() -> str:
        """Start-up errors of the code and config now on disk; empty if it would start."""
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "desk_display", "--check", "--config", str(settings.config_path),
            cwd=PACKAGE_DIR.parent,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )  # fmt: skip
        try:
            _stdout, stderr = await asyncio.wait_for(
                process.communicate(), RESTART_CHECK_TIMEOUT_SECONDS
            )
        except TimeoutError:
            process.kill()
            await process.wait()
            return "The check did not finish in time."
        return "" if process.returncode == 0 else stderr.decode(errors="replace").strip()

    def replace_process() -> None:
        screen.stop_browser()
        os.execv(sys.executable, [sys.executable, "-m", "desk_display", *sys.argv[1:]])

    async def restart(request: Request) -> JSONResponse:
        """Restart the server so changed code and config take effect. Only ever
        run by someone pressing the Restart button. The new version is tried in
        a separate process first; if it would not start, nothing is restarted
        and the reason is returned."""
        await read_json_body(request)
        if assistant.lock.locked():
            return json_error("Clank is still working. Try again when he has finished.", 409)
        problem = await check_new_version()
        if problem:
            return json_error(problem.splitlines()[-1], 400)
        asyncio.get_running_loop().call_later(RESTART_DELAY_SECONDS, replace_process)
        return JSONResponse({"ok": True}, headers=NO_CACHE)

    async def wait(request: Request) -> Response:
        """Answers after the asked-for pause. A page being photographed loads
        this as a resource so that it is not "finished loading", and so not
        photographed, until its widgets have had time to fetch their data."""
        try:
            pause = min(max(int(request.query_params.get("ms", "0")), 0), MAX_WAIT_MS)
        except ValueError:
            pause = 0
        await asyncio.sleep(pause / 1000)
        return Response(status_code=204, headers=NO_CACHE)

    async def screen_report(request: Request) -> JSONResponse:
        """A dashboard page saying what it is showing: widgets, headings, text."""
        name = request.path_params["name"]
        if not is_valid_name(name):
            return json_error("Bad dashboard name", 400)
        if len(await request.body()) > MAX_SCREEN_REPORT_BYTES:
            return json_error("Report is too large", 413)
        report = await read_json_body(request)
        screen.note_report(request.client.host if request.client else "unknown", name, report)
        return JSONResponse({"ok": True})

    async def display_ready(request: Request) -> JSONResponse:
        """Whether the display Clank is following is showing the files as they
        now are: his latest change, or an older state it has yet to leave."""
        return JSONResponse(screen.readiness(), headers=NO_CACHE)

    async def client_log(request: Request) -> JSONResponse:
        """A problem report from a display, e.g. the phone refusing to play sound,
        written to the server log where it can be read later."""
        body = await read_json_body(request)
        text = str(body.get("message", ""))[:MAX_CLIENT_LOG_LENGTH].replace("\n", " ")
        client = request.client.host if request.client else "unknown"
        log.warning("client %s reports: %s", client, text)
        client_problems.append(
            {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "client": client, "problem": text}
        )
        write_status()
        return JSONResponse({"ok": True})

    async def checks_api(request: Request) -> JSONResponse:
        """What a drawing of a dashboard found wrong with it (see inspect() in
        client/board.js): kept so that whoever asked for the drawing can read
        it with the picture."""
        name = request.path_params["name"]
        if request.method == "GET":
            return JSONResponse(checks.get(name, {}), headers=NO_CACHE)
        body = await read_json_body(request)
        found = body.get("findings")
        if not is_valid_name(name) or not isinstance(found, list):
            return json_error("Send findings as a list", 400)
        checks.pop(name, None)
        while len(checks) >= CHECKS_KEPT:
            checks.pop(next(iter(checks)))
        checks[name] = {
            "at": time.time(),
            "findings": [str(line)[:CHECK_TEXT] for line in found[:CHECK_FINDINGS]],
        }
        return JSONResponse({"ok": True})

    async def pace_api(request: Request) -> JSONResponse:
        """A display's own count of how a dashboard ran on it over the last
        minute it was on screen there."""
        if request.method == "GET":
            return JSONResponse({"pace": list(pace.values())}, headers=NO_CACHE)
        body = await read_json_body(request)
        name = str(body.get("dashboard", ""))
        numbers = [body.get("worst"), body.get("stalled"), body.get("seconds")]
        if not is_valid_name(name) or not all(isinstance(n, (int, float)) for n in numbers):
            return json_error("Send a dashboard and its numbers", 400)
        client = request.client.host if request.client else "unknown"
        pace.pop((client, name), None)
        while len(pace) >= PACE_KEPT:
            pace.pop(next(iter(pace)))
        pace[(client, name)] = {
            "at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "client": client,
            "dashboard": name,
            "worst_stall_ms": round(min(max(numbers[0], 0), 60000)),
            "stalled_ms_a_minute": round(min(max(numbers[1], 0), 60000)),
        }
        write_status()
        return JSONResponse({"ok": True})

    async def widgets_api(request: Request) -> JSONResponse:
        scripts = sorted(path.name for path in (settings.client_dir / "widgets").glob("*.js"))
        version = client_version(settings.client_dir)
        return JSONResponse(
            {"scripts": [f"/client/widgets/{name}?c={version}" for name in scripts]},
            headers=NO_CACHE,
        )

    async def socket(websocket: WebSocket) -> None:
        await websocket.accept()
        hub.clients.add(websocket)
        try:
            await websocket.send_json(dashboards_message())
            await websocket.send_json({"type": "alarms", "alarms": alarm_clock.describe()})
            await websocket.send_json(alerts_message())
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            hub.clients.discard(websocket)

    async def listen(websocket: WebSocket) -> None:
        """A display's open microphone. Sound arrives as binary messages
        (16 kHz, 16-bit, mono); what happens goes back as JSON: "wake" when the
        phrase is heard, "nothing" when no request followed, then the same
        events as /api/voice/turn. The display may also send JSON:
          view    which dashboard it shows and how big, for Clank's picture
          listen  take a request now, without the phrase (a tap, or a reply
                  that ended with a question)
          stop    the request ends here (a second tap)
          cancel  drop the request or the reply in progress
          resume  the reply has been heard out; listen for the phrase again
        """
        origin = websocket.headers.get("origin")
        own_hosts = {websocket.headers.get("host"), websocket.headers.get("x-forwarded-host")}
        if not settings.wake.enabled or (
            origin is not None and urlsplit(origin).netloc not in own_hosts
        ):
            await websocket.close(code=1008)
            return
        await websocket.accept()
        ear = await asyncio.to_thread(Ear, wake_models)
        client = websocket.client.host if websocket.client else "unknown"
        view: dict = {}
        turn: asyncio.Task | None = None
        recent: collections.deque[bytes] = collections.deque(maxlen=300)
        if settings.wake.debug:
            recent_sound[client] = recent
        level_bytes, level_peak, level_at = 0, 0, time.time()
        nearly_at = 0.0

        async def run_turn(recording: bytes, woken: bool) -> None:
            with contextlib.suppress(OSError):
                savepoints.take(settings)
            dashboard = view.get("dashboard")
            if isinstance(dashboard, str) and is_valid_name(dashboard):
                screen.look(
                    View(
                        client=client,
                        dashboard=dashboard,
                        width=clamp_side(view.get("width"), DEFAULT_VIEW[0]),
                        height=clamp_side(view.get("height"), DEFAULT_VIEW[1]),
                    )
                )
            else:
                dashboard = None
            # Said at once, so the display shows he is on it before the words
            # he heard are ready.
            await websocket.send_json({"type": "heard"})
            # A request begun by the wake phrase has the phrase at its start.
            # If the words heard do not, it was a false wake and goes no further.
            must_hear = WAKE_WORDS if woken else None
            quiet = view.get("quiet") == "1"
            async for event in assistant.turn_with_notices(
                recording, dashboard, must_hear, quiet=quiet
            ):
                await websocket.send_json(event)
                if event["type"] == "nothing":
                    log.info("client %s: woke, but the phrase was not in what was said", client)
                    ear.wait()

        def start_turn() -> None:
            nonlocal turn
            woken = ear.woken
            ear.deafen()
            turn = asyncio.create_task(run_turn(ear.recording(), woken))

        async def cancel_turn() -> None:
            nonlocal turn
            if turn is not None and not turn.done():
                turn.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await turn
            turn = None

        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                if message.get("bytes") is not None:
                    if settings.wake.debug:
                        sound = message["bytes"]
                        recent.append(sound)
                        level_bytes += len(sound)
                        samples = numpy.frombuffer(sound[: len(sound) // 2 * 2], dtype=numpy.int16)
                        if samples.size:
                            level_peak = max(level_peak, int(numpy.abs(samples).max()))
                        if time.time() - level_at >= 10:
                            log.info(
                                "client %s: %.1f s of sound in %.0f s, peak %d of 32767, ear %s",
                                client,
                                level_bytes / 32000,
                                time.time() - level_at,
                                level_peak,
                                ear.state,
                            )
                            level_bytes, level_peak, level_at = 0, 0, time.time()
                    heard = ear.feed(message["bytes"])
                    if ear.nearly and time.time() - nearly_at >= 5:
                        # At most one line every few seconds, so a television
                        # that sounds a little like the phrase cannot fill the log.
                        log.info(
                            "client %s: nearly woke, as sure as %.2f of the %.2f needed",
                            client,
                            ear.nearly,
                            settings.wake.threshold,
                        )
                        ear.nearly, nearly_at = 0.0, time.time()
                    if heard == "wake":
                        log.info("client %s: wake phrase heard", client)
                        await websocket.send_json({"type": "wake"})
                    elif heard == "request":
                        start_turn()
                    elif heard == "nothing":
                        ear.wait()
                        await websocket.send_json({"type": "nothing"})
                    continue
                try:
                    control = json.loads(message.get("text") or "{}")
                except ValueError:
                    continue
                kind = control.get("type") if isinstance(control, dict) else None
                if kind == "view":
                    view = control
                elif kind == "listen":
                    await cancel_turn()
                    ear.capture()
                elif kind == "stop" and ear.state == "capturing":
                    start_turn()
                elif kind == "cancel":
                    await cancel_turn()
                    ear.wait()
                elif kind == "resume" and (turn is None or turn.done()):
                    ear.wait()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            await cancel_turn()

    async def wake_recent(request: Request) -> JSONResponse:
        """Save what each display's microphone last sent, for listening to.
        Only with debug on in [voice.wake], and only from this computer."""
        if not settings.wake.debug or (request.client and request.client.host != "127.0.0.1"):
            raise HTTPException(status_code=404)
        saved = []
        for address, pieces in recent_sound.items():
            path = settings.cache_dir / "logs" / f"wake-{address}.wav"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(wake_wav(numpy.frombuffer(b"".join(pieces), dtype=numpy.int16)))
            saved.append(str(path))
        return JSONResponse({"saved": saved}, headers=NO_CACHE)

    async def keep_house() -> None:
        """Tidy the disk at start and once a day (see housekeeping.py)."""
        housekeeping.quiet_access_log()
        while True:
            await asyncio.to_thread(housekeeping.run, settings)
            await asyncio.sleep(housekeeping.DAY_SECONDS)

    async def watch_dashboards() -> None:
        # The server's own files are watched too, only so clients learn that a
        # restart is waiting.
        async for _changes in awatch(
            settings.dashboards_dir, settings.client_dir, *server_files(settings)
        ):
            await hub.broadcast(dashboards_message())
            # Whatever changed may have changed the picture Claude is working from,
            # and the display has not taken the change yet.
            screen.write_state()
            screen.redraw()

    async def beat() -> None:
        """Tell every display, every few seconds, that the server is still
        here. A display that stops hearing it knows its connection has died
        without closing, and makes a new one."""
        while True:
            await asyncio.sleep(BEAT_SECONDS)
            await hub.broadcast({"type": "beat"})

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette):
        watcher = asyncio.create_task(watch_dashboards())
        clock = asyncio.create_task(alarm_clock.run())
        warmer = asyncio.create_task(source_cache.keep_warm())
        housekeeper = asyncio.create_task(keep_house())
        heart = asyncio.create_task(beat())
        watchman = asyncio.create_task(alerts.run())
        if settings.voice.enabled:
            # Load the voice now, so the first reply does not wait for it.
            warm_up = asyncio.create_task(asyncio.to_thread(assistant.speaker.speak, "Ready."))
            warm_up.add_done_callback(lambda task: task.cancelled() or task.exception())
        yield
        watcher.cancel()
        clock.cancel()
        warmer.cancel()
        housekeeper.cancel()
        heart.cancel()
        watchman.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher
        await screen.close()
        await http_client.aclose()

    return Starlette(
        routes=[
            Route("/", index),
            Route("/board", board),
            Route("/api/dashboards", dashboards_api),
            Route("/api/dashboards/{name}", layout_api, methods=["GET", "PUT", "DELETE"]),
            Route("/api/order", order_api, methods=["PUT"]),
            Route("/api/alerts", alerts_api, methods=["GET", "PUT"]),
            Route("/api/alerts/seen", alerts_seen, methods=["POST"]),
            Route("/api/alerts/{name}/{alert}", alert_api, methods=["PUT", "DELETE"]),
            Route("/api/alerts/{name}/{alert}/try", alert_try, methods=["POST"]),
            Route("/api/sources", sources_api),
            Route("/api/sources/reload", reload_sources, methods=["POST"]),
            Route("/api/show", show_dashboard, methods=["POST"]),
            Route("/api/data/{name}", source_data),
            Route("/api/data/{name}/actions/{action}", source_action, methods=["POST"]),
            Route("/api/widgets", widgets_api),
            Route("/api/alarms", alarms_api, methods=["GET", "POST"]),
            Route("/api/alarms/stop", alarms_stop, methods=["POST"]),
            Route("/api/alarms/{alarm_id}", alarm_cancel, methods=["DELETE"]),
            Route("/api/spotify/login", spotify_login),
            Route("/api/spotify/callback", spotify_callback),
            Route("/clank.apk", shell_app),
            Route("/api/shell", shell_ask, methods=["POST"]),
            Route("/api/shell/next", shell_next),
            Route("/api/shell/answer", shell_answer, methods=["POST"]),
            Route("/api/ambient", ambient),
            Route("/api/voice", voice_status),
            Route("/api/voice/turn", voice_turn, methods=["POST"]),
            Route("/api/voice/text", voice_text, methods=["POST"]),
            Route("/api/voice/conversation", voice_conversation),
            Route("/api/restart", restart, methods=["POST"]),
            Route("/api/client-log", client_log, methods=["POST"]),
            Route("/api/checks/{name}", checks_api, methods=["GET", "PUT"]),
            Route("/api/pace", pace_api, methods=["GET", "POST"]),
            Route("/api/screen/{name}", screen_report, methods=["PUT"]),
            Route("/api/display-ready", display_ready),
            Route("/api/wait", wait),
            Route("/dashboards/{name}", dashboard_page),
            WebSocketRoute("/ws", socket),
            WebSocketRoute("/ws/listen", listen),
            Route("/api/wake/recent", wake_recent),
            Mount("/client", RevalidatedStaticFiles(directory=settings.client_dir)),
        ],
        middleware=[Middleware(ClientFilter, allowed=settings.allowed_clients)],
        lifespan=lifespan,
    )
