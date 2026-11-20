"""Dashboard files in the dashboards directory.

Two kinds, told apart by suffix:
  <name>.json  a layout: a grid of widgets, editable on screen and by hand
  <name>.html  a page: free-form HTML shown as it is
"""

import json
import re
import time
from dataclasses import dataclass
from pathlib import Path

NAME_PATTERN = re.compile(r"[a-z0-9][a-z0-9_-]*")
TITLE_PATTERN = re.compile(r"<title>(.*?)</title>", re.IGNORECASE | re.DOTALL)
KINDS = {".json": "layout", ".html": "page"}
TRASH_DIRECTORY = ".trash"
MAX_LAYOUT_BYTES = 512 * 1024
WIDGET_FIELDS = {"id": str, "type": str, "x": int, "y": int, "w": int, "h": int}


@dataclass(frozen=True)
class Dashboard:
    name: str
    title: str
    kind: str
    # Changes whenever the file changes, so clients know when to reload it.
    version: str


class LayoutError(ValueError):
    """A layout does not have the shape the board page expects."""


def is_valid_name(name: str) -> bool:
    return NAME_PATTERN.fullmatch(name) is not None


def dashboard_path(directory: Path, name: str, suffix: str) -> Path | None:
    """Path of the named dashboard file, or None if the name is invalid or missing."""
    if not is_valid_name(name):
        return None
    path = directory / f"{name}{suffix}"
    return path if path.is_file() else None


def default_title(name: str) -> str:
    return name.replace("-", " ").replace("_", " ").title()


def read_title(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    title = ""
    if path.suffix == ".json":
        try:
            title = str(json.loads(text).get("title", ""))
        except (ValueError, AttributeError):
            title = ""
    else:
        match = TITLE_PATTERN.search(text)
        title = match.group(1) if match else ""
    return title.strip() or default_title(path.stem)


def list_dashboards(directory: Path, first: str) -> list[Dashboard]:
    """All dashboards, with `first` leading and the rest in alphabetical order."""
    by_name: dict[str, Path] = {}
    for path in sorted(directory.iterdir()):
        if path.is_file() and path.suffix in KINDS and is_valid_name(path.stem):
            by_name.setdefault(path.stem, path)
    paths = sorted(by_name.values(), key=lambda path: (path.stem != first, path.stem))
    return [
        Dashboard(
            name=path.stem,
            title=read_title(path),
            kind=KINDS[path.suffix],
            version=str(path.stat().st_mtime_ns),
        )
        for path in paths
    ]


def validate_layout(layout: object) -> None:
    """Raise LayoutError unless `layout` has the shape the board page expects."""
    if not isinstance(layout, dict) or not isinstance(layout.get("widgets"), list):
        raise LayoutError("A layout needs a widgets list")
    if not isinstance(layout.get("title", ""), str):
        raise LayoutError("A layout title must be text")
    for widget in layout["widgets"]:
        if not isinstance(widget, dict) or not isinstance(widget.get("settings", {}), dict):
            raise LayoutError("Each widget must be an object with a settings object")
        for field, kind in WIDGET_FIELDS.items():
            if not isinstance(widget.get(field), kind) or isinstance(widget.get(field), bool):
                raise LayoutError(f"Each widget needs a {kind.__name__} '{field}'")


def write_layout(directory: Path, name: str, layout: dict) -> None:
    """Save a layout, replacing the file in one step so readers never see half of it."""
    validate_layout(layout)
    text = json.dumps(layout, indent=2, ensure_ascii=False) + "\n"
    if len(text.encode("utf-8")) > MAX_LAYOUT_BYTES:
        raise LayoutError("Layout is too large")
    target = directory / f"{name}.json"
    scratch = directory / f".{name}.json.tmp"
    scratch.write_text(text, encoding="utf-8")
    scratch.replace(target)


def trash_dashboard(directory: Path, name: str) -> bool:
    """Move a dashboard's files into the trash folder. False if there were none."""
    moved = False
    for suffix in KINDS:
        path = dashboard_path(directory, name, suffix)
        if path is None:
            continue
        trash = directory / TRASH_DIRECTORY
        trash.mkdir(exist_ok=True)
        path.replace(trash / f"{name}-{int(time.time())}{suffix}")
        moved = True
    return moved
