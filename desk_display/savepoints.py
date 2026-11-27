"""Save points: copies of what Claude can change that shows on screen, so a
spoken "undo that" can put things back.

One is taken when a voice request starts, unless nothing has changed since the
last. Each holds the dashboards, the widget scripts and config.toml. They live
in the cache folder, which Claude cannot read; it lists and restores them with
its workshop tools.
"""

import filecmp
import shutil
import time
from pathlib import Path

from desk_display.config import Settings

FOLDER = "savepoints"
KEEP = 30
DASHBOARD_SUFFIXES = {".json", ".html"}


def covered(settings: Settings) -> dict[str, Path]:
    """Every file a save point holds: its place in the save point -> where it lives."""
    files = {"config.toml": settings.config_path}
    for path in settings.dashboards_dir.iterdir():
        if path.is_file() and path.suffix in DASHBOARD_SUFFIXES and not path.name.startswith("."):
            files[f"dashboards/{path.name}"] = path
    for path in (settings.client_dir / "widgets").glob("*.js"):
        files[f"widgets/{path.name}"] = path
    return files


def home_of(settings: Settings, name: str) -> Path:
    """Where the file a save point calls `name` belongs."""
    if name == "config.toml":
        return settings.config_path
    folder, _, filename = name.partition("/")
    base = settings.dashboards_dir if folder == "dashboards" else settings.client_dir / "widgets"
    return base / filename


def saved_files(point: Path) -> dict[str, Path]:
    return {path.relative_to(point).as_posix(): path for path in point.rglob("*") if path.is_file()}


def left_alone(files: dict[str, Path], leave: frozenset[str]) -> dict[str, Path]:
    """`files` without those of the dashboards named in `leave`."""

    def dashboard(name: str) -> str | None:
        folder, _, filename = name.partition("/")
        return filename.split(".")[0] if folder == "dashboards" else None

    return {name: path for name, path in files.items() if dashboard(name) not in leave}


def differences(settings: Settings, point: Path, leave: frozenset[str] = frozenset()) -> list[str]:
    """What restoring `point` would do, file by file; empty if nothing.
    Dashboards named in `leave` are passed over."""
    now, then = left_alone(covered(settings), leave), left_alone(saved_files(point), leave)
    changes = [f"remove {name}" for name in sorted(now.keys() - then.keys())]
    changes += [f"bring back {name}" for name in sorted(then.keys() - now.keys())]
    changes += [
        f"put back {name}"
        for name in sorted(now.keys() & then.keys())
        if not filecmp.cmp(now[name], then[name], shallow=False)
    ]
    return changes


def points(settings: Settings) -> list[Path]:
    """Save points, oldest first."""
    folder = settings.cache_dir / FOLDER
    return sorted(path for path in folder.iterdir() if path.is_dir()) if folder.is_dir() else []


def take(settings: Settings) -> Path | None:
    """Save the current state, unless it is what the latest save point holds."""
    existing = points(settings)
    if existing and not differences(settings, existing[-1]):
        return None
    point = settings.cache_dir / FOLDER / time.strftime("%Y%m%d-%H%M%S")
    for name, path in covered(settings).items():
        target = point / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
    for old in existing[: max(len(existing) + 1 - KEEP, 0)]:
        shutil.rmtree(old, ignore_errors=True)
    return point


def restore(settings: Settings, point_id: str, leave: frozenset[str] = frozenset()) -> list[str]:
    """Put everything back as it was at a save point, and say what changed.
    Dashboards named in `leave` stay exactly as they are (they are locked).

    The state being left is saved first, so a restore can itself be undone.
    Dashboards that did not exist then go to the dashboards' trash folder.
    Raises KeyError if there is no such save point.
    """
    point = settings.cache_dir / FOLDER / point_id
    if point_id not in {path.name for path in points(settings)}:
        raise KeyError(point_id)
    changes = differences(settings, point, leave)
    take(settings)
    then = left_alone(saved_files(point), leave)
    for name, path in left_alone(covered(settings), leave).items():
        if name in then:
            continue
        if name.startswith("dashboards/"):
            trash = settings.dashboards_dir / ".trash"
            trash.mkdir(exist_ok=True)
            path.replace(trash / f"{path.stem}-{int(time.time())}{path.suffix}")
        else:
            path.unlink()
    for name, saved in then.items():
        target = home_of(settings, name)
        if not target.exists() or not filecmp.cmp(saved, target, shallow=False):
            shutil.copy(saved, target)
    return changes
