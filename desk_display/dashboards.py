"""Dashboard files in the dashboards directory.

Two kinds, told apart by suffix:
  <name>.json  a layout: a grid of widgets, editable on screen and by hand
  <name>.html  a page: free-form HTML shown as it is

A layout may have a companion that git does not track:
  <name>.local.json  what a person has put into its widgets: a team, a record
                     of results, whatever a widget keeps for itself. It is
                     {"widgets": {<widget id>: {<setting>: <value>}}}, laid
                     over the layout's own settings when a display asks for
                     it, as config.local.toml is laid over config.toml. So the
                     layout can be shared and what was recorded in it stays
                     at home.
"""

import json
import re
import time
from dataclasses import dataclass
from pathlib import Path

from desk_display.alerts import LEVELS, check_alerts

NAME_PATTERN = re.compile(r"[a-z0-9][a-z0-9_-]*")
TITLE_PATTERN = re.compile(r"<title>(.*?)</title>", re.IGNORECASE | re.DOTALL)
KINDS = {".json": "layout", ".html": "page"}
TRASH_DIRECTORY = ".trash"
# The order a person has put the dashboards in: a JSON list of names.
ORDER_FILE = ".order.json"
# The groups a person has sorted the dashboards into, which the display's
# groups button picks between: {"groups": [{"name", "dashboards": [names]}]}.
# Without it, a display uses the starting set in client/groups.json.
GROUPS_FILE = ".groups.json"
MAX_GROUPS = 12
# The look every display wears, picked on a display: one of THEMES, kept as
# {"theme": name}. The stylesheets for each are client/themes.css; "classic"
# is the look the display began with, and what is worn when nothing is kept.
THEME_FILE = ".theme.json"
THEMES = (
    "classic",
    "tonal",
    "hardware",
    "glance",
    "pixel",
    "noir",
    "broadsheet",
    "blueprint",
    "porcelain",
    "deco",
    "blocks",
    "departures",
)
MAX_GROUP_NAME = 40
LOCAL_SUFFIX = ".local.json"
MAX_LAYOUT_BYTES = 512 * 1024
MAX_TABS = 8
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


def read_order(directory: Path) -> list[str]:
    """The names in the order a person chose, or nothing if they never did."""
    try:
        order = json.loads((directory / ORDER_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(order, list):
        return []
    return [name for name in order if isinstance(name, str)]


def write_order(directory: Path, names: list[str]) -> list[str]:
    """Save the order of the dashboards and return what was kept: the names
    given that are dashboards, once each, so the file can never outgrow them.
    A dashboard left out comes after these, as a new one does."""
    known = {item.name for item in list_dashboards(directory, "")}
    kept = list(dict.fromkeys(name for name in names if name in known))
    scratch = directory / f"{ORDER_FILE}.tmp"
    scratch.write_text(json.dumps(kept, indent=2) + "\n", encoding="utf-8")
    scratch.replace(directory / ORDER_FILE)
    return kept


def read_theme(directory: Path) -> str:
    """The look the displays wear (see THEMES): "classic" unless a person
    has picked another."""
    try:
        found = json.loads((directory / THEME_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return THEMES[0]
    name = found.get("theme") if isinstance(found, dict) else None
    return name if name in THEMES else THEMES[0]


def write_theme(directory: Path, name: str) -> str:
    """Keep the look a person picked. Only a name from THEMES is ever
    written, so the file cannot grow."""
    if name not in THEMES:
        raise ValueError(f"No theme is called {name}")
    scratch = directory / f"{THEME_FILE}.tmp"
    scratch.write_text(json.dumps({"theme": name}) + "\n", encoding="utf-8")
    scratch.replace(directory / THEME_FILE)
    return name


def read_groups(directory: Path) -> list[dict] | None:
    """The groups a person has sorted the dashboards into (see GROUPS_FILE),
    or None if they never have, when a display uses client/groups.json."""
    try:
        found = json.loads((directory / GROUPS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(found, dict) or not isinstance(found.get("groups"), list):
        return None
    return clean_groups(found["groups"], None)


def clean_groups(groups: list, known: set[str] | None) -> list[dict]:
    """Groups as {"name", "dashboards"}, cut to their limits: MAX_GROUPS of
    them, names of at most MAX_GROUP_NAME characters and used once, and each
    dashboard named once in a group (and, given `known`, only dashboards that
    exist), so the file can never outgrow the dashboards."""
    kept: list[dict] = []
    for group in groups:
        if not isinstance(group, dict) or not isinstance(group.get("name"), str):
            continue
        name = group["name"].strip()[:MAX_GROUP_NAME]
        members = group.get("dashboards")
        if (
            not name
            or name == "All"
            or any(other["name"] == name for other in kept)
            or not isinstance(members, list)
        ):
            continue
        names = (member for member in members if isinstance(member, str) and is_valid_name(member))
        kept.append(
            {
                "name": name,
                "dashboards": list(dict.fromkeys(m for m in names if known is None or m in known)),
            }
        )
        if len(kept) == MAX_GROUPS:
            break
    return kept


def write_groups(directory: Path, groups: list) -> list[dict]:
    """Save the groups of dashboards and return what was kept."""
    known = {item.name for item in list_dashboards(directory, "")}
    kept = clean_groups(groups, known)
    scratch = directory / f"{GROUPS_FILE}.tmp"
    scratch.write_text(json.dumps({"groups": kept}, indent=2) + "\n", encoding="utf-8")
    scratch.replace(directory / GROUPS_FILE)
    return kept


def list_dashboards(directory: Path, first: str) -> list[Dashboard]:
    """All dashboards, in the order a person chose (see ORDER_FILE). Any not
    placed yet follow alphabetically; where nothing has been placed, `first`
    leads."""
    by_name: dict[str, Path] = {}
    for path in sorted(directory.iterdir()):
        if path.is_file() and path.suffix in KINDS and is_valid_name(path.stem):
            by_name.setdefault(path.stem, path)
    order = read_order(directory)
    place = {name: at for at, name in reversed(list(enumerate(order)))}
    if not place:
        place = {first: 0}
    paths = sorted(by_name.values(), key=lambda path: (place.get(path.stem, len(place)), path.stem))
    return [
        Dashboard(
            name=path.stem,
            title=read_title(path),
            kind=KINDS[path.suffix],
            version=str(max(path.stat().st_mtime_ns, local_stamp(directory, path.stem))),
        )
        for path in paths
    ]


def local_stamp(directory: Path, name: str) -> int:
    """When a layout's companion file last changed, or 0 if it has none."""
    try:
        return (directory / f"{name}{LOCAL_SUFFIX}").stat().st_mtime_ns
    except OSError:
        return 0


def read_local(directory: Path, name: str) -> dict[str, dict]:
    """What a layout's companion file holds: each widget's own settings by
    the widget's id. Nothing, if there is no file or it cannot be read."""
    try:
        kept = json.loads((directory / f"{name}{LOCAL_SUFFIX}").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    widgets = kept.get("widgets") if isinstance(kept, dict) else None
    if not isinstance(widgets, dict):
        return {}
    return {key: value for key, value in widgets.items() if isinstance(value, dict)}


def write_local(directory: Path, name: str, widgets: dict[str, dict]) -> None:
    """Save a layout's companion file in one step, or take it away when
    there is nothing to keep in it."""
    target = directory / f"{name}{LOCAL_SUFFIX}"
    kept = {key: value for key, value in widgets.items() if value}
    if not kept:
        target.unlink(missing_ok=True)
        return
    text = json.dumps({"widgets": kept}, indent=2, ensure_ascii=False) + "\n"
    if len(text.encode("utf-8")) > MAX_LAYOUT_BYTES:
        raise LayoutError("What this dashboard's widgets keep is too large")
    scratch = directory / f".{name}{LOCAL_SUFFIX}.tmp"
    scratch.write_text(text, encoding="utf-8")
    scratch.replace(target)


def read_layout(directory: Path, name: str) -> dict | None:
    """A layout as a display should have it: the file, with what its
    companion keeps laid over each widget's settings. None if there is no
    such layout or it cannot be read."""
    path = dashboard_path(directory, name, ".json")
    if path is None:
        return None
    try:
        layout = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    kept = read_local(directory, name)
    if isinstance(layout, dict) and kept:
        for widget in layout.get("widgets", []):
            if isinstance(widget, dict) and widget.get("id") in kept:
                widget["settings"] = {**widget.get("settings", {}), **kept[widget["id"]]}
    return layout


def save_layout(directory: Path, name: str, layout: dict, personal: object = None) -> None:
    """Save a layout as a display holds it, each setting to where it belongs:
    what a widget keeps for itself to the companion file, the rest to the
    layout. A setting is the widget's own if the companion already has it or
    if the display says so (`personal`: {<widget id>: [<setting>, ...]}, the
    settings its widget types mark as hidden or personal)."""
    validate_layout(layout)
    kept = read_local(directory, name)
    said = personal if isinstance(personal, dict) else {}
    own: dict[str, dict] = {}
    shared = {**layout, "widgets": []}
    for widget in layout["widgets"]:
        marked = said.get(widget["id"])
        keys = set(kept.get(widget["id"], {})) | {
            key for key in marked or [] if isinstance(key, str)
        }
        settings = widget.get("settings", {})
        own[widget["id"]] = {key: value for key, value in settings.items() if key in keys}
        rest = {key: value for key, value in settings.items() if key not in keys}
        shared["widgets"].append({**widget, "settings": rest})
    write_local(directory, name, own)
    write_layout(directory, name, shared)


def keep_local(directory: Path, name: str, widget_id: str, changes: dict) -> None:
    """Change settings one widget keeps for itself, in the companion file,
    leaving the layout as it is. A value of None takes a setting away."""
    kept = read_local(directory, name)
    mine = {**kept.get(widget_id, {}), **changes}
    kept[widget_id] = {key: value for key, value in mine.items() if value is not None}
    write_local(directory, name, kept)


def tab_title(tab: object) -> str:
    """The title of one entry in a layout's tabs, or "" if it is not one."""
    if isinstance(tab, dict):
        when = tab.get("when", {})
        tab = tab.get("title") if isinstance(when, dict) else ""
    return tab.strip() if isinstance(tab, str) else ""


def tab_index(layout: dict, widget: dict) -> int:
    """Which tab a widget is on: the first where it names none."""
    titles = [tab_title(tab) for tab in layout.get("tabs", [])]
    return titles.index(widget["tab"]) if widget.get("tab") in titles else 0


def validate_layout(layout: object) -> None:
    """Raise LayoutError unless `layout` has the shape the board page expects."""
    if not isinstance(layout, dict) or not isinstance(layout.get("widgets"), list):
        raise LayoutError("A layout needs a widgets list")
    if not isinstance(layout.get("title", ""), str):
        raise LayoutError("A layout title must be text")
    titles = [tab_title(tab) for tab in layout.get("tabs", [])]
    if not isinstance(layout.get("tabs", []), list) or not all(titles):
        raise LayoutError("tabs is a list of titles, or of {title, when} objects")
    if len(set(titles)) != len(titles) or len(titles) > MAX_TABS:
        raise LayoutError(f"Tabs need different titles, and at most {MAX_TABS} of them")
    if layout.get("tabsAt", "top") not in ("top", "side"):
        raise LayoutError('tabsAt is "top" or "side"')
    values = layout.get("values", {})
    if not isinstance(values, dict) or not all(
        isinstance(value, (str, int, float)) for value in values.values()
    ):
        raise LayoutError("values is an object of names with text or numbers")
    for widget in layout["widgets"]:
        if not isinstance(widget, dict) or not isinstance(widget.get("settings", {}), dict):
            raise LayoutError("Each widget must be an object with a settings object")
        for field, kind in WIDGET_FIELDS.items():
            if not isinstance(widget.get(field), kind) or isinstance(widget.get(field), bool):
                raise LayoutError(f"Each widget needs a {kind.__name__} '{field}'")
        if "tab" in widget and widget["tab"] not in titles:
            raise LayoutError(f"Widget '{widget['id']}' names a tab that is not in tabs")
    try:
        check_alerts(layout, titles)
    except ValueError as error:
        raise LayoutError(str(error)) from None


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


def change_alert(directory: Path, name: str, alert_id: str, do: str | None) -> bool:
    """Set how loudly one of a layout's alerts is raised, or with None take
    the alert out of the layout. False if there is no such alert."""
    path = dashboard_path(directory, name, ".json")
    if path is None or (do is not None and do not in LEVELS):
        return False
    layout = json.loads(path.read_text(encoding="utf-8"))
    alerts = layout.get("alerts", []) if isinstance(layout, dict) else []
    found = [alert for alert in alerts if isinstance(alert, dict) and alert.get("id") == alert_id]
    if not found:
        return False
    if do is None:
        layout["alerts"] = [alert for alert in alerts if alert not in found]
    else:
        found[0]["do"] = do
    write_layout(directory, name, layout)
    return True


def trash_dashboard(directory: Path, name: str) -> bool:
    """Move a dashboard's files into the trash folder. False if there were none."""
    moved = False
    for suffix in (*KINDS, LOCAL_SUFFIX):
        path = dashboard_path(directory, name, suffix)
        if path is None:
            continue
        trash = directory / TRASH_DIRECTORY
        trash.mkdir(exist_ok=True)
        path.replace(trash / f"{name}-{int(time.time())}{suffix}")
        moved = True
    return moved
