"""Workshop tools for the voice assistant, served over MCP on stdio.

What Claude needs to build dashboards well: try an API before committing to
it, see the data a source really returns, load new sources without a restart,
check a layout, look at any dashboard at any size, and bring one into view.

Claude Code starts this module for the length of a voice request (see
`[voice.brain.mcp]` in the config). It talks to the running display server on
this computer and, for the tools that try things out, to public addresses only.

Run by hand: python -m desk_display.workshop_tools --config config.toml
"""

import argparse
import ipaddress
import json
import re
import socket
import subprocess
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display import mcp_client, savepoints
from desk_display.config import Settings, load_settings
from desk_display.dashboards import LayoutError, is_valid_name, validate_layout

TIMEOUT_SECONDS = 20
MAX_REDIRECTS = 5
MAX_BODY_BYTES = 2_000_000
# How much of anything is handed back, so one reply never floods the conversation.
MAX_REPLY_CHARS = 6000
OUTLINE_DEPTH = 6
OUTLINE_KEYS = 40
OUTLINE_TEXT = 80
PREVIEW_FILE = "preview.png"
COLUMNS, ROWS = 12, 8
WIDGET_TYPE = re.compile(r"""registerWidget\(\s*["']([a-z0-9-]+)["']""")
PATH_STEP = re.compile(r"([^.\[\]]+)|\[(\d+)\]")
INSTRUCTIONS = """\
Tools for building dashboards. The usual order: probe_url to try an API, add a
[sources.<name>] table to config.toml, reload_sources, read_source to see the
real data, write the widget and the layout, check_dashboard, preview and look.
list_save_points and restore_save_point undo earlier requests.
docs/clank-playbook.md has the full method and a list of APIs that need no key."""


class WorkshopError(ToolError):
    """A tool could not do what was asked; the message says why. Being a
    ToolError, its message reaches Claude instead of a bare "tool failed"."""


def outline(value: object, depth: int = OUTLINE_DEPTH) -> object:
    """The shape of some JSON: every key, one example of each list's items, and
    short strings, so a large reply can be understood without reading all of it."""
    if isinstance(value, dict):
        if depth == 0:
            return f"{{object with {len(value)} keys}}"
        shown = {key: outline(item, depth - 1) for key, item in list(value.items())[:OUTLINE_KEYS]}
        if len(value) > OUTLINE_KEYS:
            shown["..."] = f"{len(value) - OUTLINE_KEYS} more keys"
        return shown
    if isinstance(value, list):
        if not value:
            return []
        if depth == 0:
            return f"[list of {len(value)}]"
        return [f"list of {len(value)}; the first is:", outline(value[0], depth - 1)]
    if isinstance(value, str) and len(value) > OUTLINE_TEXT:
        return value[:OUTLINE_TEXT] + "..."
    return value


def follow(value: object, path: str) -> object:
    """The part of `value` at a path such as events[0].competitions."""
    for key, index in PATH_STEP.findall(path):
        try:
            value = value[int(index)] if index else value[key]
        except (KeyError, IndexError, TypeError):
            raise WorkshopError(f"Nothing at '{index or key}' in path '{path}'") from None
    return value


def describe(value: object, path: str = "") -> str:
    """`value` (or the part at `path`) in full if it is small, as an outline if not."""
    if path:
        value = follow(value, path)
    full = json.dumps(value, indent=1, ensure_ascii=False)
    if len(full) <= MAX_REPLY_CHARS:
        return full
    # As deep an outline as fits.
    for depth in range(OUTLINE_DEPTH, 0, -1):
        shape = json.dumps(outline(value, depth), indent=1, ensure_ascii=False)
        if len(shape) <= MAX_REPLY_CHARS:
            break
    shape = shape[:MAX_REPLY_CHARS]
    return f"Too large to show whole; this is its outline. Give a path to see a part.\n{shape}"


def require_public(url: str) -> None:
    """Raise unless `url` is an http(s) address on the public internet. The
    tools that try things out must not reach this computer, the home network
    or the tailnet, whoever is asking."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise WorkshopError("Only http and https addresses can be used.")
    try:
        found = socket.getaddrinfo(parts.hostname, parts.port or 443, proto=socket.IPPROTO_TCP)
    except OSError:
        raise WorkshopError(f"{parts.hostname} could not be found.") from None
    for entry in found:
        if not ipaddress.ip_address(entry[4][0]).is_global:
            raise WorkshopError("Only public internet addresses can be used.")


class Workshop:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.folder = settings.config_path.parent
        self.server = f"http://{settings.hosts[0]}:{settings.port}"
        self.agent = {"User-Agent": settings.user_agent}

    def ask_server(self, method: str, path: str, **options: object) -> object:
        try:
            response = httpx.request(
                method, self.server + path, timeout=TIMEOUT_SECONDS + 10, **options
            )
        except httpx.HTTPError:
            raise WorkshopError("The display server did not answer.") from None
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400:
            raise WorkshopError(str(body.get("error", f"The server said {response.status_code}.")))
        return body

    def probe(self, url: str, headers: dict[str, str], path: str) -> str:
        for _hop in range(MAX_REDIRECTS + 1):
            require_public(url)
            try:
                with httpx.stream(
                    "GET", url, headers={**self.agent, **headers}, timeout=TIMEOUT_SECONDS
                ) as response:
                    if response.is_redirect and "location" in response.headers:
                        url = urljoin(url, response.headers["location"])
                        continue
                    body = b""
                    for chunk in response.iter_bytes():
                        body += chunk
                        if len(body) > MAX_BODY_BYTES:
                            break
            except httpx.HTTPError as error:
                raise WorkshopError(f"The request failed: {type(error).__name__}") from None
            kind = response.headers.get("content-type", "unknown")
            report = f"Status {response.status_code}, {kind}, {len(body)} bytes"
            if len(body) > MAX_BODY_BYTES:
                return f"{report} or more: too large to use as a source."
            try:
                return f"{report}\n{describe(json.loads(body), path)}"
            except ValueError:
                text = body.decode(errors="replace")[:MAX_REPLY_CHARS]
                return f"{report}. Not JSON; it begins:\n{text}"
        raise WorkshopError("Too many redirects.")

    def widget_types(self) -> set[str]:
        types: set[str] = set()
        for script in (self.settings.client_dir / "widgets").glob("*.js"):
            types.update(WIDGET_TYPE.findall(script.read_text(encoding="utf-8", errors="replace")))
        return types

    def check_dashboard(self, name: str) -> list[str]:
        """Everything wrong with a layout file, in words; empty if it is sound."""
        if not is_valid_name(name):
            return ["Dashboard names use lowercase letters, digits, - and _"]
        path = self.settings.dashboards_dir / f"{name}.json"
        try:
            layout = json.loads(path.read_text(encoding="utf-8"))
            validate_layout(layout)
        except OSError:
            return [f"There is no dashboards/{name}.json"]
        except (ValueError, LayoutError) as error:
            return [f"The file is not a valid layout: {error}"]
        problems = []
        types = self.widget_types()
        sources = {item["name"] for item in self.ask_server("GET", "/api/sources")["sources"]}
        widgets = layout["widgets"]
        ids = [widget["id"] for widget in widgets]
        problems += [
            f"Two widgets share the id '{i}'" for i in sorted(set(ids)) if ids.count(i) > 1
        ]
        for widget in widgets:
            label = f"Widget '{widget['id']}' ({widget['type']})"
            x, y, w, h = (widget[side] for side in "xywh")
            if widget["type"] not in types:
                problems.append(f"{label}: there is no widget type '{widget['type']}'")
            if w < 1 or h < 1 or x < 0 or y < 0 or x + w > COLUMNS or y + h > ROWS:
                problems.append(f"{label} does not fit the {COLUMNS} x {ROWS} grid")
            for key, value in widget.get("settings", {}).items():
                named = value if isinstance(value, list) else [value]
                if key in ("source", "sources"):
                    problems += [
                        f"{label}: source '{item}' is not loaded"
                        for item in named
                        if isinstance(item, str) and item and item not in sources
                    ]
        for index, first in enumerate(widgets):
            for second in widgets[index + 1 :]:
                if (
                    first["x"] < second["x"] + second["w"]
                    and second["x"] < first["x"] + first["w"]
                    and first["y"] < second["y"] + second["h"]
                    and second["y"] < first["y"] + first["h"]
                ):
                    problems.append(f"Widgets '{first['id']}' and '{second['id']}' overlap")
        return problems

    def preview(self, dashboard: str, width: int, height: int) -> str:
        screen = self.settings.screen
        if not is_valid_name(dashboard):
            raise WorkshopError("Dashboard names use lowercase letters, digits, - and _")
        if (self.settings.dashboards_dir / f"{dashboard}.json").is_file():
            url = f"{self.server}/board?name={dashboard}&snapshot={screen.settle_ms}"
        elif (self.settings.dashboards_dir / f"{dashboard}.html").is_file():
            url = f"{self.server}/dashboards/{dashboard}"
        else:
            raise WorkshopError(f"There is no dashboard named '{dashboard}'.")
        output = self.folder / PREVIEW_FILE
        output.unlink(missing_ok=True)
        values = {
            "url": url,
            "output": str(output),
            "width": min(max(width, 240), 4000),
            "height": min(max(height, 240), 4000),
            # Not the server's own browser folder: two browsers cannot share one.
            "profile": str(self.settings.cache_dir / "preview-browser"),
        }
        try:
            subprocess.run(
                [part.format_map(values) for part in screen.command],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=screen.timeout_seconds,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            pass
        if not output.exists():
            raise WorkshopError("The picture could not be drawn.")
        return f"Saved as {PREVIEW_FILE} in the project folder; read that file to see it."


def create_server(workshop: Workshop) -> MCPServer:
    server = MCPServer("workshop", instructions=INSTRUCTIONS)

    @server.tool()
    def probe_url(url: str, headers: dict[str, str] | None = None, path: str = "") -> str:
        """GET a public address and see what comes back: status, type, and the
        JSON itself, or its outline when it is large. `path` (for example
        events[0].teams) shows one part in full. Use it to try an API before
        making it a source. It cannot fill in keys from the config; for an API
        that needs one, add the source and use read_source."""
        return workshop.probe(url, headers or {}, path)

    @server.tool()
    def list_sources() -> dict:
        """The sources the running server has loaded (name, label, kind, type)
        and the ones whose latest fetch failed, with the reason."""
        status = {}
        try:
            status = json.loads((workshop.folder / "server-status.json").read_text("utf-8"))
        except (OSError, ValueError):
            pass
        return {
            "sources": workshop.ask_server("GET", "/api/sources")["sources"],
            "failing": status.get("sources_failing", {}),
        }

    @server.tool()
    def read_source(name: str, path: str = "") -> str:
        """The data a source is serving to dashboards right now, exactly as a
        widget's load() receives it: in full if small, as an outline if large.
        `path` (for example events[0].competitions) shows one part."""
        payload = workshop.ask_server("GET", f"/api/data/{name}")
        return describe(payload["data"], path)

    @server.tool()
    def reload_sources() -> dict:
        """Make the server take up the [sources] and [variables] now in
        config.toml, with no restart. Says which sources were added, removed
        and changed, or what is wrong with the config. Other config changes
        and Python changes still need the Restart button."""
        return workshop.ask_server("POST", "/api/sources/reload", json={})

    @server.tool()
    def check_dashboard(name: str) -> list[str]:
        """Check a layout in dashboards/ after writing it: shape, widget types
        that exist, sources that are loaded, the grid's edges, overlaps. Returns
        the problems found; an empty list means it is sound."""
        return workshop.check_dashboard(name)

    @server.tool()
    def preview(dashboard: str, width: int = 1280, height: int = 800) -> str:
        """Draw any dashboard at any size and save the picture as preview.png,
        whatever the display is showing. Use it to see a dashboard that is not
        on screen, or both shapes of one: wide (1280 x 800) and the tablet
        upright (800 x 1186). Takes a few seconds."""
        return workshop.preview(dashboard, width, height)

    @server.tool()
    def show_dashboard(name: str, widget: str = "") -> dict:
        """Bring a dashboard into view on the display, as a swipe would. With a
        widget's id, that widget then fills the screen, as a tap on it would;
        without one, the dashboard shows whole."""
        return workshop.ask_server(
            "POST", "/api/show", json={"dashboard": name, "widget": widget or None}
        )

    @server.tool()
    def delete_dashboard(name: str) -> dict:
        """Remove a dashboard from the display. Its file goes to the trash
        folder, and a save point can bring it back. Only when asked to."""
        return workshop.ask_server("DELETE", f"/api/dashboards/{name}", json={})

    @server.tool()
    def list_save_points() -> list[dict]:
        """Earlier states of the dashboards, widget scripts and config.toml,
        newest first. One is saved as each spoken request starts, if anything
        had changed. Each says what restoring it would do. To undo the last
        request that changed something, restore the newest one that would do
        anything."""
        return [
            {"id": point.name, "restoring_would": savepoints.differences(workshop.settings, point)}
            for point in reversed(savepoints.points(workshop.settings)[-10:])
        ]

    @server.tool()
    def restore_save_point(point_id: str) -> dict:
        """Put the dashboards, widget scripts and config.toml back as they were
        at a save point, then reload the sources. The state being left is saved
        first, so this can itself be undone. Dashboards made since go to the
        trash folder."""
        try:
            changes = savepoints.restore(workshop.settings, point_id)
        except KeyError:
            raise WorkshopError("There is no such save point.") from None
        return {
            "done": changes,
            "sources": workshop.ask_server("POST", "/api/sources/reload", json={}),
        }

    @server.tool()
    async def mcp_list_tools(url: str, headers: dict[str, str] | None = None) -> list[dict]:
        """The tools a remote MCP server offers (name, description, input), to
        judge whether one could feed a dashboard. Public servers only."""
        require_public(url)
        try:
            return await mcp_client.list_tools(url, headers)
        except mcp_client.McpError as error:
            raise WorkshopError(str(error)) from None

    @server.tool()
    async def mcp_call_tool(
        url: str, tool: str, arguments: dict | None = None, headers: dict[str, str] | None = None
    ) -> str:
        """Call a tool on a remote MCP server once and see its result, before
        making it a source with type = "mcp". Only call tools that read; never
        one that changes or sends anything."""
        require_public(url)
        try:
            return describe(await mcp_client.call_tool(url, tool, arguments, headers))
        except mcp_client.McpError as error:
            raise WorkshopError(str(error)) from None

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Workshop tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    create_server(Workshop(load_settings(args.config))).run()


if __name__ == "__main__":
    main()
