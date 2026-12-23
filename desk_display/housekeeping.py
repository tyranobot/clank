"""Keeping what Clank writes to disk from growing without limit.

Run once when the server starts and once a day after that. Everything here is
either a log, a cache or something already thrown away; nothing a person made
and still has is ever removed. docs/storage.md has the whole plan, including
what is deliberately left alone.
"""

import logging
import shutil
import time
from pathlib import Path

from desk_display import history, state
from desk_display.config import Settings
from desk_display.dashboards import TRASH_DIRECTORY

DAY_SECONDS = 86400
# A log past this size is cut down to its newest part.
MAX_LOG_BYTES = 10 * 1024 * 1024
KEPT_LOG_BYTES = 1024 * 1024
# A dashboard in the trash is deleted for good after this long.
TRASH_DAYS = 30
# The headless browser's own folders are caches; past this size they are emptied.
MAX_BROWSER_BYTES = 200 * 1024 * 1024
BROWSER_FOLDERS = ("screen-browser", "preview-browser", "page-browser", "own-browser")
# Sound saved for tuning the wake phrase is someone's room; it does not linger.
WAKE_RECORDING_DAYS = 2
# Routine requests are left out of the log: a display asks for these many
# times a minute, and they say nothing when they succeed.
ROUTINE = ("GET /api/data/", "GET /client/", "PUT /api/screen/", "GET /api/alarms", "GET /api/wait")
# The sign-in's return address carries a one-time code, which has no place in a log.
ROUTINE += ("GET /api/spotify/callback",)
# The tablet app's service asks for work a few times a minute, all day.
ROUTINE += ("GET /api/shell/next",)

# Everything Clank writes for himself, apart from the voice models, which are
# large and never change, and folders a development session made for its own
# work. Each thing has its own limit; this is the sum they must stay under.
OWN_BUDGET_BYTES = 1000**3
FIXED_FOLDERS = ("kokoro", "wake")
# What Clank himself keeps in the cache folder. Anything else there was put
# by a person or a development session, and is reported, never removed.
OWN_NAMES = (
    "logs",
    "state",
    "savepoints",
    "screen-browser",
    "preview-browser",
    "page-browser",
    "history.db",
    "history.db-wal",
    "history.db-shm",
    "alarms.json",
    "voice-session.json",
    "brain",
    "thinks-with.json",
    "spotify-account.json",
    "spotify-heard.json",
    "homekit.json",
    "clank.apk",
)
# With less than this free on the disk, history stops being written. The
# snapshots that carry things across a restart still are: they are small and
# overwrite themselves. The Computer dashboard warns before it comes to this.
STOP_HISTORY_FREE_BYTES = 10 * 1000**3

log = logging.getLogger("uvicorn.error")


class QuietRoutine(logging.Filter):
    """Drops the access log's lines for routine requests that succeeded."""

    def filter(self, record: logging.LogRecord) -> bool:
        # uvicorn's access records carry (client, method, path, version, status).
        try:
            _client, method, path, _version, status = record.args
        except (TypeError, ValueError):
            return True
        succeeded = int(status) < 400
        return not (succeeded and f"{method} {path}".startswith(ROUTINE))


def quiet_access_log() -> None:
    logging.getLogger("uvicorn.access").addFilter(QuietRoutine())


def folder_size(folder: Path) -> int:
    return sum(path.stat().st_size for path in folder.rglob("*") if path.is_file())


def trim_log(path: Path) -> bool:
    """Cut an overgrown log down to its newest part. The server keeps writing
    to the same file, which it opened for appending, so nothing is lost after."""
    if not path.is_file() or path.stat().st_size <= MAX_LOG_BYTES:
        return False
    with path.open("rb+") as handle:
        handle.seek(-KEPT_LOG_BYTES, 2)
        newest = handle.read()
        handle.seek(0)
        handle.write(newest[newest.find(b"\n") + 1 :])
        handle.truncate()
    return True


def tidy(settings: Settings) -> list[str]:
    """Do the housekeeping now, and say what was done."""
    done = []
    now = time.time()
    logs = settings.cache_dir / "logs"
    if logs.is_dir():
        for path in logs.glob("*.log"):
            if trim_log(path):
                done.append(f"trimmed {path.name}")
        for path in logs.glob("wake-*.wav"):
            if now - path.stat().st_mtime > WAKE_RECORDING_DAYS * DAY_SECONDS:
                path.unlink()
                done.append(f"deleted {path.name}")
    trash = settings.dashboards_dir / TRASH_DIRECTORY
    if trash.is_dir():
        for path in trash.iterdir():
            if path.is_file() and now - path.stat().st_mtime > TRASH_DAYS * DAY_SECONDS:
                path.unlink()
                done.append(f"emptied {path.name} from the trash")
    done.extend(state.tidy())
    done.extend(history.STORE.tidy())
    for name in BROWSER_FOLDERS:
        folder = settings.cache_dir / name
        if folder.is_dir() and folder_size(folder) > MAX_BROWSER_BYTES:
            shutil.rmtree(folder, ignore_errors=True)
            done.append(f"emptied the {name} cache")
    return done


def usage(settings: Settings) -> dict[str, float]:
    """How much disk each thing Clank writes is using, in megabytes."""
    cache = settings.cache_dir
    sizes = {}
    for path in sorted(cache.iterdir()) if cache.is_dir() else []:
        size = folder_size(path) if path.is_dir() else path.stat().st_size
        sizes[path.name] = round(size / 1e6, 1)
    trash = settings.dashboards_dir / TRASH_DIRECTORY
    if trash.is_dir():
        sizes["dashboards/.trash"] = round(folder_size(trash) / 1e6, 1)
    return sizes


def storage(settings: Settings) -> dict:
    """What Clank's storage comes to, against its limits, in megabytes: his
    own writing, the fixed models, and whatever else is in the cache folder."""
    sizes = usage(settings)
    cache_names = (
        {path.name for path in settings.cache_dir.iterdir()}
        if settings.cache_dir.is_dir()
        else set()
    )
    saved = {
        f"{name}.json" for name, source in settings.sources.items() if source.options.get("persist")
    }
    own = {
        name: size
        for name, size in sizes.items()
        if name in OWN_NAMES or name in saved or "/" in name
    }
    fixed = {name: sizes[name] for name in FIXED_FOLDERS if name in sizes}
    other = {
        name: sizes[name]
        for name in cache_names
        if name in sizes and name not in own and name not in fixed
    }
    try:
        free = shutil.disk_usage(settings.cache_dir).free
    except OSError:
        free = None
    return {
        "own_mb": round(sum(own.values()), 1),
        "own_budget_mb": OWN_BUDGET_BYTES // 10**6,
        "over_budget": sum(own.values()) * 1e6 > OWN_BUDGET_BYTES,
        "own": own,
        "models_mb": round(sum(fixed.values()), 1),
        # Not Clank's: a development session's work, to be deleted by whoever made it.
        "other": other,
        "snapshots_mb": round(state.size() / 1e6, 1),
        "snapshots_limit_mb": state.MAX_FOLDER_BYTES // 2**20,
        "history_mb": round(history.STORE.size() / 1e6, 1),
        "history_limit_mb": history.MAX_BYTES // 2**20,
        "history_paused": history.STORE.paused,
        "disk_free_gb": None if free is None else round(free / 1e9, 1),
        "history_stops_below_gb": STOP_HISTORY_FREE_BYTES // 1000**3,
    }


def watch_disk(settings: Settings) -> None:
    """Stop writing history while the disk is nearly full, and start again
    when it is not. Cheap enough to do every minute."""
    try:
        free = shutil.disk_usage(settings.cache_dir).free
    except OSError:
        return
    low = free < STOP_HISTORY_FREE_BYTES
    if low != history.STORE.paused:
        history.STORE.paused = low
        if low:
            log.warning(
                "housekeeping: under %d GB free; history is not being written",
                STOP_HISTORY_FREE_BYTES // 1000**3,
            )
        else:
            log.info("housekeeping: the disk has room again; history is being written")


def run(settings: Settings) -> None:
    try:
        for line in tidy(settings):
            log.info("housekeeping: %s", line)
        found = storage(settings)
        if found["over_budget"]:
            log.warning(
                "housekeeping: Clank's own files come to %s MB, over the %s MB they should stay under: %s",
                found["own_mb"],
                found["own_budget_mb"],
                found["own"],
            )
    except OSError as error:
        log.warning("housekeeping could not finish: %s", error)
