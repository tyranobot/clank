"""The past of the few numbers worth keeping: one small database, with a hard
limit on its size.

A source asks for this with `history = true` and names the numbers to keep
(`history_fields = ["temperature", "humidity"]`, each a path into its data).
Only numbers are kept, and only when they change: a temperature that has not
moved in an hour is one row, not sixty. Each number of each source is a
series, "<source>.<field>".

What is kept thins as it ages (see THIN): every change for a day, then a value
every five minutes for a month, every hour for a year, every day after that.
A thinned value is the average over its stretch, weighted by how long each
reading stood, so the hours a furnace ran can still be added up years later.

The file may not pass MAX_BYTES. Past it, the oldest tenth of the largest
series goes, and again until it fits. When the disk is nearly full, writing
stops altogether (`paused`). docs/storage.md has the rule this follows.
"""

import contextlib
import functools
import logging
import sqlite3
import threading
import time
from pathlib import Path

MAX_BYTES = 200 * 1024 * 1024
# (older than this many seconds, one value per this many seconds), coarsest last.
THIN = ((86400, 300), (30 * 86400, 3600), (365 * 86400, 86400))
MAX_FIELDS = 12
# The most points one question may be answered with.
MAX_POINTS = 2000
DAY = 86400

log = logging.getLogger("uvicorn.error")


def value_at(data: object, path: str) -> float | None:
    """The number at a dotted path into a source's data, or None. True and
    false count as 1 and 0, so "is it running" can be added up."""
    for part in path.split("."):
        if not isinstance(data, dict):
            return None
        data = data.get(part)
    if isinstance(data, bool):
        return 1.0 if data else 0.0
    return float(data) if isinstance(data, int | float) else None


def one_at_a_time(method):
    """The store has one connection, so one thing uses it at a time."""

    @functools.wraps(method)
    def held(self, *args, **kwargs):
        with self.lock:
            return method(self, *args, **kwargs)

    return held


class History:
    def __init__(self) -> None:
        self.path: Path | None = None
        self.db: sqlite3.Connection | None = None
        # series -> the value last written, so that only changes are.
        self.last: dict[str, float] = {}
        # True while the disk is too full to write to.
        self.paused = False
        self.lock = threading.RLock()

    def open(self, path: Path) -> None:
        self.path = path
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # Written from the server's own thread and read and tidied from
            # others, one at a time (see `one_at_a_time`).
            self.db = sqlite3.connect(path, check_same_thread=False)
            # Asked for before anything else, or a new file never gives space back.
            self.db.execute("PRAGMA auto_vacuum=INCREMENTAL")
            self.db.execute("PRAGMA journal_mode=WAL")
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS points (series TEXT NOT NULL, at REAL NOT NULL,"
                " value REAL NOT NULL, PRIMARY KEY (series, at)) WITHOUT ROWID"
            )
            # How far each series has been thinned at each step.
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS thinned (series TEXT NOT NULL, step INTEGER NOT NULL,"
                " upto REAL NOT NULL, PRIMARY KEY (series, step)) WITHOUT ROWID"
            )
            self.db.commit()
        except (OSError, sqlite3.Error) as error:
            log.warning("history: the store could not be opened: %s", error)
            self.db = None

    @one_at_a_time
    def close(self) -> None:
        if self.db is not None:
            with contextlib.suppress(sqlite3.Error):
                self.db.commit()
                self.db.close()
            self.db = None

    # -- writing --

    @one_at_a_time
    def record(self, source: str, values: dict[str, float | None], at: float | None = None) -> None:
        """Note these numbers for a source, each only if it has changed."""
        if self.db is None or self.paused:
            return
        at = time.time() if at is None else at
        rows = []
        for field, value in list(values.items())[:MAX_FIELDS]:
            series = f"{source}.{field}"
            if value is None:
                continue
            if series not in self.last:
                found = self.db.execute(
                    "SELECT value FROM points WHERE series = ? ORDER BY at DESC LIMIT 1", (series,)
                ).fetchone()
                if found:
                    self.last[series] = found[0]
            if self.last.get(series) != value:
                self.last[series] = value
                rows.append((series, at, float(value)))
        if rows:
            try:
                self.db.executemany("INSERT OR REPLACE INTO points VALUES (?, ?, ?)", rows)
                self.db.commit()
            except sqlite3.Error as error:
                log.warning("history: could not write: %s", error)

    def record_from(self, source: str, fields: object, data: object, at: float) -> None:
        """Note the numbers a source's config names, out of the data it gave."""
        if not isinstance(fields, list):
            return
        names = [name for name in fields if isinstance(name, str)][:MAX_FIELDS]
        self.record(source, {name: value_at(data, name) for name in names}, at)

    # -- reading --

    def steps(self, series: str, since: float, until: float) -> list[tuple[float, float]]:
        """The series between two moments, as the value standing at `since`
        followed by each change after it."""
        if self.db is None:
            return []
        before = self.db.execute(
            "SELECT value FROM points WHERE series = ? AND at <= ? ORDER BY at DESC LIMIT 1",
            (series, since),
        ).fetchone()
        rows = self.db.execute(
            "SELECT at, value FROM points WHERE series = ? AND at > ? AND at <= ? ORDER BY at",
            (series, since, until),
        ).fetchall()
        return ([(since, before[0])] if before else []) + rows

    @one_at_a_time
    def read(self, source: str, field: str, since: float, until: float, step: float) -> dict:
        """One value per `step` seconds from `since`: the average over each
        stretch, weighted by how long each reading stood, or None where
        nothing was known."""
        until = min(until, time.time())
        step = max(step, (until - since) / MAX_POINTS, 1)
        rows = self.steps(f"{source}.{field}", since, until)
        times, values = [], []
        at, current, start = 0, None, since
        while start < until:
            end = min(start + step, until)
            total = known = 0.0
            moment = start
            while at < len(rows) and rows[at][0] <= start:
                current = rows[at][1]
                at += 1
            while at < len(rows) and rows[at][0] < end:
                if current is not None:
                    total += current * (rows[at][0] - moment)
                    known += rows[at][0] - moment
                moment, current = rows[at]
                at += 1
            if current is not None:
                total += current * (end - moment)
                known += end - moment
            times.append(start)
            values.append(round(total / known, 3) if known else None)
            start = end
        return {"times": times, "values": values, "step": step}

    @one_at_a_time
    def series(self) -> list[dict]:
        if self.db is None:
            return []
        rows = self.db.execute(
            "SELECT series, COUNT(*), MIN(at), MAX(at) FROM points GROUP BY series ORDER BY series"
        ).fetchall()
        return [
            {"series": name, "points": count, "from": first, "to": last}
            for name, count, first, last in rows
        ]

    # -- keeping it small --

    def size(self) -> int:
        if self.path is None:
            return 0
        return sum(
            one.stat().st_size
            for one in (self.path, Path(f"{self.path}-wal"), Path(f"{self.path}-shm"))
            if one.exists()
        )

    @one_at_a_time
    def thin(self, now: float | None = None) -> int:
        """Replace what has aged past each line in THIN with one value per
        stretch. Returns how many rows that removed."""
        if self.db is None:
            return 0
        now = time.time() if now is None else now
        removed = 0
        for (name,) in self.db.execute("SELECT DISTINCT series FROM points").fetchall():
            for age, step in THIN:
                upto = (now - age) // step * step
                done = self.db.execute(
                    "SELECT upto FROM thinned WHERE series = ? AND step = ?", (name, step)
                ).fetchone()
                first = self.db.execute("SELECT MIN(at) FROM points WHERE series = ?", (name,))
                start = max(done[0] if done else 0, (first.fetchone()[0] or upto) // step * step)
                if start >= upto:
                    continue
                rows = self.steps(name, start, upto)
                kept = self.averaged(rows, start, upto, step)
                self.db.execute(
                    "DELETE FROM points WHERE series = ? AND at > ? AND at <= ?",
                    (name, start, upto),
                )
                self.db.executemany(
                    "INSERT OR REPLACE INTO points VALUES (?, ?, ?)",
                    [(name, at, value) for at, value in kept],
                )
                self.db.execute(
                    "INSERT OR REPLACE INTO thinned VALUES (?, ?, ?)", (name, step, upto)
                )
                removed += len([row for row in rows if row[0] > start]) - len(kept)
        self.db.commit()
        return max(removed, 0)

    @staticmethod
    def averaged(rows: list, start: float, upto: float, step: float) -> list[tuple[float, float]]:
        """`rows` (a value and each change after it) as one row per stretch of
        `step` in which anything changed, holding that stretch's weighted
        average, and a row after it holding the value that then stood, so the
        average is not carried into the quiet stretches that follow. The rows
        sit just inside their stretch, clear of the one at its start."""
        kept: list[tuple[float, float]] = []
        at, current = 0, None
        while at < len(rows) and rows[at][0] <= start:
            current = rows[at][1]
            at += 1
        begin = start
        while begin < upto:
            end = begin + step
            total = known = 0.0
            moment, changed = begin, False
            while at < len(rows) and rows[at][0] <= end:
                if current is not None:
                    total += current * (rows[at][0] - moment)
                    known += rows[at][0] - moment
                moment, current = rows[at]
                changed = True
                at += 1
            if changed and current is not None:
                total += current * (end - moment)
                known += end - moment
                kept.append((begin + step / 1000, round(total / known, 4) if known else current))
                kept.append((end, current))
            begin = end
        # A row that only repeats the one before it says nothing.
        tidy: list[tuple[float, float]] = []
        for row in kept:
            if tidy and tidy[-1][0] == row[0]:
                tidy[-1] = row
            elif not tidy or tidy[-1][1] != row[1]:
                tidy.append(row)
        return tidy

    @one_at_a_time
    def hold_to_size(self) -> int:
        """Drop the oldest of the largest series until the file fits. Returns
        how many rows went."""
        if self.db is None:
            return 0
        gone = 0
        for _ in range(200):
            if self.size() <= MAX_BYTES:
                break
            largest = self.db.execute(
                "SELECT series, COUNT(*) FROM points GROUP BY series ORDER BY COUNT(*) DESC LIMIT 1"
            ).fetchone()
            if not largest or largest[1] < 10:
                break
            cut = self.db.execute(
                "SELECT at FROM points WHERE series = ? ORDER BY at LIMIT 1 OFFSET ?",
                (largest[0], largest[1] // 10),
            ).fetchone()[0]
            self.db.execute("DELETE FROM points WHERE series = ? AND at < ?", (largest[0], cut))
            self.db.commit()
            self.db.execute("PRAGMA incremental_vacuum").fetchall()
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            gone += largest[1] // 10
        return gone

    @one_at_a_time
    def tidy(self) -> list[str]:
        done = []
        try:
            thinned = self.thin()
            if thinned:
                done.append(f"thinned {thinned} old rows of history")
            dropped = self.hold_to_size()
            if dropped:
                done.append(
                    f"dropped the oldest {dropped} rows of history to stay within the limit"
                )
            if self.db is not None:
                self.db.execute("PRAGMA incremental_vacuum").fetchall()
                self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error as error:
            done.append(f"history could not be tidied: {error}")
        return done


STORE = History()
