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
BROWSER_FOLDERS = ("screen-browser", "preview-browser")
# Sound saved for tuning the wake phrase is someone's room; it does not linger.
WAKE_RECORDING_DAYS = 2
# Routine requests are left out of the log: a display asks for these many
# times a minute, and they say nothing when they succeed.
ROUTINE = ("GET /api/data/", "GET /client/", "PUT /api/screen/", "GET /api/alarms", "GET /api/wait")
# The sign-in's return address carries a one-time code, which has no place in a log.
ROUTINE += ("GET /api/spotify/callback",)
# The tablet app's service asks for work a few times a minute, all day.
ROUTINE += ("GET /api/shell/next",)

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


def run(settings: Settings) -> None:
    try:
        for line in tidy(settings):
            log.info("housekeeping: %s", line)
    except OSError as error:
        log.warning("housekeeping could not finish: %s", error)
