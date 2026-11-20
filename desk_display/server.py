"""Display server: serves the client page and dashboards, pushes changes over WebSocket."""

import asyncio
import contextlib
import ipaddress
import json
import logging
import os
import re
import sys
import time
from dataclasses import asdict
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket, WebSocketDisconnect
from watchfiles import awatch

from desk_display.config import Settings
from desk_display.dashboards import (
    dashboard_path,
    is_valid_name,
    list_dashboards,
    trash_dashboard,
    write_layout,
)
from desk_display.providers import PROVIDERS
from desk_display.screen import Screen, View, clamp_side
from desk_display.sources import FetchContext, SourceCache, SourceError
from desk_display.voice import VoiceAssistant

NO_CACHE = {"Cache-Control": "no-cache"}
PACKAGE_DIR = Path(__file__).resolve().parent
RESTART_CHECK_TIMEOUT_SECONDS = 60
MAX_CLIENT_LOG_LENGTH = 500
MAX_SCREEN_REPORT_BYTES = 200_000
# The size a dashboard is drawn at when a device does not say how big it is.
DEFAULT_VIEW = (1280, 800)
MAX_WAIT_MS = 10_000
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

    assistant = VoiceAssistant(
        settings.voice, http_client, settings.cache_dir / "voice-session.json"
    )

    screen = Screen(
        settings.screen,
        f"http://{settings.hosts[0]}:{settings.port}",
        settings.config_path.parent,
        settings.cache_dir / "screen-browser",
    )
    status_path = settings.config_path.parent / STATUS_FILE
    written_status: dict = {}

    def write_status() -> None:
        status = {
            "started": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(started_at)),
            "note": "Sources added to config.toml after 'started' are not loaded until a restart.",
            "sources_loaded": sorted(settings.sources),
            "sources_failing": dict(source_cache.problems),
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
            # Changes when the server restarts; clients reload then too, since
            # what they learned from the old one (its sources) may be out of date.
            "server_started": started_at,
            # The server's code or config changed since it started; clients
            # offer a Restart button, and a person decides when to press it.
            "restart_needed": any(
                path.stat().st_mtime > started_at for path in server_files(settings)
            ),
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
            path = dashboard_path(settings.dashboards_dir, name, ".json")
            if path is None:
                return json_error("No such layout", 404)
            return FileResponse(path, media_type="application/json", headers=NO_CACHE)
        body = await read_json_body(request)
        if request.method == "DELETE":
            if not trash_dashboard(settings.dashboards_dir, name):
                return json_error("No such dashboard", 404)
            return JSONResponse({"ok": True})
        if dashboard_path(settings.dashboards_dir, name, ".html") is not None:
            return json_error("A page with that name already exists", 409)
        try:
            write_layout(settings.dashboards_dir, name, body)
        except ValueError as error:
            return json_error(str(error), 400)
        return JSONResponse({"ok": True})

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
        return JSONResponse(payload, headers=NO_CACHE)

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

    async def voice_status(request: Request) -> JSONResponse:
        return JSONResponse({"enabled": settings.voice.enabled}, headers=NO_CACHE)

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
            async for event in assistant.turn_with_notices(recording, dashboard):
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

    async def client_log(request: Request) -> JSONResponse:
        """A problem report from a display, e.g. the phone refusing to play sound,
        written to the server log where it can be read later."""
        body = await read_json_body(request)
        text = str(body.get("message", ""))[:MAX_CLIENT_LOG_LENGTH].replace("\n", " ")
        client = request.client.host if request.client else "unknown"
        log.warning("client %s reports: %s", client, text)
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
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            hub.clients.discard(websocket)

    async def watch_dashboards() -> None:
        # The server's own files are watched too, only so clients learn that a
        # restart is waiting.
        async for _changes in awatch(
            settings.dashboards_dir, settings.client_dir, *server_files(settings)
        ):
            await hub.broadcast(dashboards_message())
            # Whatever changed may have changed the picture Claude is working from.
            screen.redraw()

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette):
        watcher = asyncio.create_task(watch_dashboards())
        yield
        watcher.cancel()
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
            Route("/api/sources", sources_api),
            Route("/api/data/{name}", source_data),
            Route("/api/data/{name}/actions/{action}", source_action, methods=["POST"]),
            Route("/api/widgets", widgets_api),
            Route("/api/voice", voice_status),
            Route("/api/voice/turn", voice_turn, methods=["POST"]),
            Route("/api/restart", restart, methods=["POST"]),
            Route("/api/client-log", client_log, methods=["POST"]),
            Route("/api/screen/{name}", screen_report, methods=["PUT"]),
            Route("/api/wait", wait),
            Route("/dashboards/{name}", dashboard_page),
            WebSocketRoute("/ws", socket),
            Mount("/client", RevalidatedStaticFiles(directory=settings.client_dir)),
        ],
        middleware=[Middleware(ClientFilter, allowed=settings.allowed_clients)],
        lifespan=lifespan,
    )
