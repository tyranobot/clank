"""Display server: serves the client page and dashboards, pushes changes over WebSocket."""

import asyncio
import contextlib
import ipaddress
import json
import re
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
from desk_display.sources import FetchContext, SourceCache, SourceError
from desk_display.voice import VoiceAssistant

NO_CACHE = {"Cache-Control": "no-cache"}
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


def create_app(settings: Settings, http_client: httpx.AsyncClient | None = None) -> Starlette:
    hub = Hub()
    http_client = http_client or create_http_client(settings)
    source_cache = SourceCache(
        settings.sources,
        PROVIDERS,
        FetchContext(client=http_client, variables=settings.variables),
        settings.cache_dir,
    )

    assistant = VoiceAssistant(settings.voice, http_client)

    def dashboards_message() -> dict:
        dashboards = list_dashboards(settings.dashboards_dir, settings.first_dashboard)
        return {
            "type": "dashboards",
            "dashboards": [asdict(item) for item in dashboards],
            # Clients reload themselves when this changes.
            "client_version": client_version(settings.client_dir),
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
            return json_error(str(error), 503)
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

        async def events():
            async for event in assistant.turn(recording, request.query_params.get("dashboard")):
                yield json.dumps(event) + "\n"

        return StreamingResponse(events(), media_type="application/x-ndjson", headers=NO_CACHE)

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
        async for _changes in awatch(settings.dashboards_dir, settings.client_dir):
            await hub.broadcast(dashboards_message())

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette):
        watcher = asyncio.create_task(watch_dashboards())
        yield
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher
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
            Route("/dashboards/{name}", dashboard_page),
            WebSocketRoute("/ws", socket),
            Mount("/client", RevalidatedStaticFiles(directory=settings.client_dir)),
        ],
        middleware=[Middleware(ClientFilter, allowed=settings.allowed_clients)],
        lifespan=lifespan,
    )
