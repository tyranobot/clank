"""What Clank holds in memory, kept across a restart.

Much of what the display shows is gathered over time and held only in memory:
a thermostat's readings, the boats heard on a radio feed, what each alert has
already seen, the last copy of every source. A restart used to lose all of it.
Here each such thing registers a way to describe itself, and that description
is written to a small file in `.cache/state/` every few minutes and as the
server stops, to be read back when it starts.

These are snapshots, not history: each file is overwritten, and whoever reads
one back drops what is too old to be true. docs/storage.md has the limits,
which are enforced here.
"""

import hashlib
import json
import logging
import re
import time
from collections.abc import Callable
from pathlib import Path

# No snapshot may be larger than this; one that would be is not written.
MAX_FILE_BYTES = 2 * 1024 * 1024
# All of them together. Past it, the ones written longest ago go first.
MAX_FOLDER_BYTES = 50 * 1024 * 1024
# A snapshot nothing has claimed for this long belonged to something that is gone.
UNCLAIMED_DAYS = 30
SAVE_SECONDS = 300
# Copies of source data are only a convenience after a restart, and large, so
# they are written less often.
SLOW_SAVE_SECONDS = 3600
NAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,80}")

log = logging.getLogger("uvicorn.error")

folder: Path | None = None
# name -> (how to describe it, how often to write it, when last written, digest of that)
keepers: dict[str, list] = {}
# Names already said to be too large, so the log hears it once.
too_large: set[str] = set()
# Set once the last snapshots have been written; nothing is written after.
finished = False


def open_folder(path: Path) -> None:
    """Say where snapshots live. Until this is called nothing is kept or recalled."""
    global folder
    folder = path


def path_of(name: str) -> Path | None:
    if folder is None or not NAME.fullmatch(name):
        return None
    return folder / f"{name}.json"


def keep(name: str, describe: Callable[[], object], every: float = SAVE_SECONDS) -> None:
    """Have `describe()` written under `name` from now on. It returns
    something JSON can hold, or None when there is nothing worth keeping."""
    keepers[name] = [describe, every, time.time(), ""]


def let_go(name: str) -> None:
    keepers.pop(name, None)


def recall(name: str, within: float | None = None) -> object | None:
    """What was last kept under `name`, or None. With `within`, only if it
    was written in the last that many seconds."""
    path = path_of(name)
    if path is None:
        return None
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        if within is not None and time.time() - saved["saved_at"] > within:
            return None
        # Reading a snapshot claims it, so the tidy leaves it alone.
        path.touch()
        return saved["data"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def save(only_due: bool = True) -> None:
    """Write the snapshots that are due, or all of them as the server stops."""
    if folder is None or finished:
        return
    now = time.time()
    for name, keeper in list(keepers.items()):
        describe, every, written_at, digest = keeper
        path = path_of(name)
        if path is None or (only_due and now - written_at < every):
            continue
        keeper[2] = now
        try:
            data = describe()
            if data is None:
                continue
            text = json.dumps({"saved_at": now, "data": data}, default=str)
        except (TypeError, ValueError, RuntimeError) as error:
            log.warning("state: %s could not be described: %s", name, error)
            continue
        if len(text) > MAX_FILE_BYTES:
            if name not in too_large:
                too_large.add(name)
                log.warning("state: %s is over %d MB and is not kept", name, MAX_FILE_BYTES >> 20)
            continue
        # Unchanged since it was last written: leave the disk alone.
        same = hashlib.sha256(json.dumps(data, default=str).encode()).hexdigest()
        if same == digest and path.exists():
            continue
        try:
            folder.mkdir(parents=True, exist_ok=True)
            fresh = path.with_suffix(".new")
            fresh.write_text(text, encoding="utf-8")
            fresh.replace(path)
            keeper[3] = same
        except OSError as error:
            log.warning("state: %s could not be written: %s", name, error)


def finish() -> None:
    """Write everything one last time and then write no more. A server that
    has been told to stop can linger while its connections close, by which
    time the one replacing it is running and the files are that one's."""
    global finished
    save(only_due=False)
    finished = True


def tidy() -> list[str]:
    """Remove snapshots nothing claims any more, and hold the folder to its size."""
    done: list[str] = []
    if folder is None or not folder.is_dir():
        return done
    now = time.time()
    files = sorted(folder.glob("*.json"), key=lambda path: path.stat().st_mtime)
    for path in list(files):
        unclaimed = path.stem not in keepers
        if unclaimed and now - path.stat().st_mtime > UNCLAIMED_DAYS * 86400:
            path.unlink()
            files.remove(path)
            done.append(f"deleted the unclaimed snapshot {path.name}")
    total = sum(path.stat().st_size for path in files)
    for path in files:
        if total <= MAX_FOLDER_BYTES:
            break
        total -= path.stat().st_size
        path.unlink()
        done.append(f"deleted the snapshot {path.name} to stay within the limit")
    for stray in folder.glob("*.new"):
        stray.unlink()
    return done


def size() -> int:
    if folder is None or not folder.is_dir():
        return 0
    return sum(path.stat().st_size for path in folder.glob("*.json"))
