"""What is on the display, written to files so headless Claude can look.

Two views of the same thing, both next to the config:

  screen.png         the dashboard on screen, drawn by a headless browser on
                     this computer at the asking device's size
  screen-state.json  what that device's own page reports: each widget's place,
                     heading and visible text, including error messages

Both are refreshed when a voice request starts and again shortly after any
dashboard or client file changes, so Claude can check the result of its edits.
"""

import asyncio
import contextlib
import json
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from urllib.parse import urlencode

IMAGE_FILE = "screen.png"
STATE_FILE = "screen-state.json"
# Changes arrive in bursts (an edit touches several files); wait for quiet.
REDRAW_DELAY_SECONDS = 1.5
MIN_SIDE, MAX_SIDE = 240, 4000
# A display that has reported nothing for this long may be asleep or closed.
DISPLAY_QUIET_SECONDS = 30


@dataclass(frozen=True)
class ScreenSettings:
    enabled: bool
    # The browser command, with {url}, {output}, {width}, {height} and
    # {profile} (a folder the browser may keep its cache in) filled in.
    command: list[str]
    timeout_seconds: float
    # How long the page holds off "finished loading" so its widgets have their
    # data before the picture is taken.
    settle_ms: int


@dataclass(frozen=True)
class View:
    """What one device is looking at."""

    client: str
    dashboard: str
    width: int
    height: int


def clamp_side(value: object, fallback: int) -> int:
    try:
        return min(max(int(float(value)), MIN_SIDE), MAX_SIDE)
    except (TypeError, ValueError):
        return fallback


class Screen:
    def __init__(
        self, settings: ScreenSettings, base_url: str, folder: Path, profile_dir: Path
    ) -> None:
        self.settings = settings
        self.base_url = base_url
        self.image_path = folder / IMAGE_FILE
        self.state_path = folder / STATE_FILE
        self.profile_dir = profile_dir
        # The device that last spoke to Claude; its view is the one kept on file.
        self.view: View | None = None
        # client address -> dashboard name -> what its page last reported
        self.reports: dict[str, dict[str, dict]] = {}
        self.drawing = asyncio.Lock()
        self.pending: asyncio.Task | None = None
        self.browser: asyncio.subprocess.Process | None = None
        # Which dashboard the picture on disk shows, and what of it.
        self.pictured: tuple[str, dict[str, str]] | None = None
        # Set by the server: what version the dashboards' files are at now,
        # and where the layouts are, to tell whether a display has caught up.
        self.code_version: Callable[[], str] | None = None
        self.dashboards_dir: Path | None = None
        # Set by the server: what to add to the address a picture is drawn
        # from (the pass that lets a locked dashboard be drawn, see locks.py).
        self.url_extra: Callable[[], str] = lambda: ""

    def note_report(self, client: str, dashboard: str, report: dict) -> None:
        """Record what a device says its dashboard is showing.

        Only the dashboard in view on a device reports, so a report also says
        where that device is and how big it is. The device being followed (the
        last to speak to Claude, or failing that the first to report) has its
        picture redrawn whenever it moves to another dashboard or changes size,
        which keeps a picture ready before anyone asks about it.
        """
        self.reports.setdefault(client, {})[dashboard] = {**report, "reported_at": time.time()}
        if self.view is not None and self.view.client != client:
            return
        seen = View(
            client=client,
            dashboard=dashboard,
            width=clamp_side(report.get("width"), self.view.width if self.view else MIN_SIDE),
            height=clamp_side(report.get("height"), self.view.height if self.view else MIN_SIDE),
        )
        moved = seen != self.view
        self.view = seen
        self.write_state()
        if moved:
            self.redraw()

    def in_words(self, client: str, dashboard: str) -> str:
        """Where on a dashboard a device is, for what Claude is told with each
        request: its tab, the widget filling the screen, the page open in it."""
        report = self.reports.get(client, {}).get(dashboard)
        if report is None:
            return ""
        told = f" Its {report['tab']} tab is open." if report.get("tab") else ""
        filling = report.get("maximized")
        for widget in report.get("widgets") or []:
            if not filling or widget.get("id") != filling:
                continue
            name = str(widget.get("heading") or widget.get("type") or "")[:80]
            told += f" The widget '{filling}' ({name}) fills the screen"
            page = str(widget.get("detail") or "")[:120]
            told += f', with the page "{page}" open in it.' if page else "."
        return told

    def whereabouts(self, client: str) -> str:
        """Which dashboard a device is on and where on it, to tell whether it
        has moved since."""
        if self.view is None or self.view.client != client:
            return ""
        return self.view.dashboard + self.in_words(client, self.view.dashboard)

    def within(self, view: View) -> dict[str, str]:
        """The tab and the widget to draw a view with, so that the picture
        shows what the device does."""
        report = self.reports.get(view.client, {}).get(view.dashboard, {})
        found = {"tab": report.get("tab"), "widget": report.get("maximized")}
        return {name: str(value) for name, value in found.items() if value}

    def readiness(self) -> dict:
        """Whether the display being followed is showing the files as they are
        now. It is once it has loaded the dashboards' latest code and has
        reported since its layout last changed; until then it is still showing
        what was there before."""
        if self.view is None:
            return {"display": None, "up_to_date": False, "why": "No display has reported yet."}
        report = self.reports.get(self.view.client, {}).get(self.view.dashboard, {})
        latest = self.code_version() if self.code_version else ""
        code_loaded = str(report.get("code", "")) >= latest
        changed_at = 0.0
        if self.dashboards_dir is not None:
            layout = self.dashboards_dir / f"{self.view.dashboard}.json"
            changed_at = layout.stat().st_mtime if layout.is_file() else 0.0
        layout_loaded = report.get("reported_at", 0) >= changed_at
        asleep = time.time() - report.get("reported_at", 0) > DISPLAY_QUIET_SECONDS
        why = "It is showing the latest files."
        if not code_loaded:
            why = "It has not loaded the latest widget code yet."
        elif not layout_loaded:
            why = "It has not shown the latest layout yet."
        if not (code_loaded and layout_loaded) and asleep:
            why += " It has said nothing for a while: it may be asleep or closed."
        return {
            "display": self.view.dashboard,
            "up_to_date": code_loaded and layout_loaded,
            "why": why,
        }

    def forget(self) -> None:
        """Stop following the view, and remove what was on file about it: its
        dashboard has been locked away."""
        if self.pending is not None and not self.pending.done():
            self.pending.cancel()
        if self.view is not None:
            for reports in self.reports.values():
                reports.pop(self.view.dashboard, None)
        self.view = None
        self.pictured = None
        self.image_path.unlink(missing_ok=True)
        self.state_path.unlink(missing_ok=True)

    def write_state(self) -> None:
        if self.view is None:
            return
        state = {
            "device": asdict(self.view),
            "showing": self.view.dashboard,
            # Whether what follows is the files as they are now, or what the
            # display showed before a change it has yet to take.
            "up_to_date": self.readiness()["up_to_date"],
            "dashboards": self.reports.get(self.view.client, {}),
        }
        self.state_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")

    async def draw(self) -> None:
        """Save a picture of the dashboard in view. Failures leave the old picture."""
        view = self.view
        if view is None or not self.settings.enabled:
            return
        within = self.within(view)
        inside = f"&{urlencode({**within, 'plain': '1'})}" if within else ""
        values = {
            "url": f"{self.base_url}/board?name={view.dashboard}{inside}"
            f"&snapshot={self.settings.settle_ms}{self.url_extra()}",
            "output": str(self.image_path),
            "width": view.width,
            "height": view.height,
            "profile": str(self.profile_dir),
        }
        command = [part.format_map(values) for part in self.settings.command]
        async with self.drawing:
            try:
                self.browser = await asyncio.create_subprocess_exec(
                    *command,
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
            except OSError:
                return
            try:
                await asyncio.wait_for(self.browser.wait(), self.settings.timeout_seconds)
            except TimeoutError:
                self.stop_browser()
                await self.browser.wait()
            if self.image_path.exists():
                self.pictured = (view.dashboard, within)

    def stop_browser(self) -> None:
        """End a drawing in progress, so no browser is left behind."""
        if self.browser is not None and self.browser.returncode is None:
            self.browser.kill()

    def look(self, view: View) -> None:
        """Start keeping `view` on file: its state now, its picture as soon as drawn."""
        self.view = view
        self.write_state()
        if self.pictured != (view.dashboard, self.within(view)):
            # A picture of some other dashboard, or another part of it, would mislead; better none
            # until the right one is drawn.
            self.image_path.unlink(missing_ok=True)
            self.pictured = None
        self.redraw(delay=0)

    def redraw(self, delay: float = REDRAW_DELAY_SECONDS) -> None:
        """Draw the view again after `delay`, replacing any redraw still waiting."""
        if self.view is None:
            return
        if self.pending is not None and not self.pending.done():
            self.pending.cancel()

        async def later() -> None:
            await asyncio.sleep(delay)
            await self.draw()

        self.pending = asyncio.create_task(later())

    async def close(self) -> None:
        self.stop_browser()
        if self.pending is not None:
            self.pending.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.pending
