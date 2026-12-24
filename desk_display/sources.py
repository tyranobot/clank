"""Data sources: named, cached feeds that dashboards read at /api/data/<name>.

Each source in the config names a provider (its `type`). The provider knows how
to fetch the data; this module only decides when a cached copy is still good.
"""

import asyncio
import contextlib
import hashlib
import json
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from urllib.parse import quote

import httpx

from desk_display import history, state

# A failed fetch is retried after this long, however slow the source's refresh is.
FAILURE_RETRY_SECONDS = 60
# A source somebody asked for recently is being watched: it is kept fresh in
# the background, so that the next request never waits for the fetch. Recently
# means within this long, or two and a half of the source's own refresh
# periods if that is longer, so a widget that asks every ten minutes still
# counts as watching.
WATCH_SECONDS = 300
WATCH_PERIODS = 2.5
# How many copies fetched with a display's own values (a location, a stock
# symbol) are kept at once.
MAX_VALUE_SLOTS = 250
# How many copies of one source may be fetched at the same moment: a page may
# want eighty players or four stocks, and one after another they are slow. A
# source with `gap_seconds` is asked one at a time.
FETCHES_AT_ONCE = 4
# What a dashboard may send as the value of a client variable: a number, a
# symbol or a plain name such as "usd-coin". Nothing that could change the
# shape of an address.
CLIENT_VALUE_PATTERN = re.compile(r"-?[A-Za-z0-9_.][A-Za-z0-9_.-]{0,31}")
# How long the value of a client text may be: words to look something up by.
# A source may allow more with `client_text_length`, up to the second.
MAX_CLIENT_TEXT, MOST_CLIENT_TEXT = 100, 2000


@dataclass(frozen=True)
class Source:
    name: str
    type: str
    label: str
    # Tells widgets what shape the data has, e.g. "scoreboard" or "calendar".
    kind: str
    refresh_seconds: float
    # Every other key from the source's config table, for the provider to read.
    # `client_variables` lists the [variables] a dashboard may override per
    # request (/api/data/<name>?latitude=...), e.g. to use a device's location.
    # `client_texts` lists those that may be any words (the name of a place,
    # something to search for), which are encoded before they reach an address.
    options: dict


@dataclass(frozen=True)
class FetchContext:
    client: httpx.AsyncClient
    variables: dict[str, object]
    # Reads another source by name, as a display would: for a provider that
    # is made of other sources.
    read: Callable[[str], Awaitable[dict]] | None = None


@dataclass(frozen=True)
class Provider:
    # Identifies what a fetch would return right now. When it changes (a dated
    # URL rolling over to a new day, say) the cached copy is dropped. The dict
    # holds the client variables sent with the request.
    key: Callable[[Source, FetchContext, dict], str]
    fetch: Callable[[Source, FetchContext, str], Awaitable[object]]
    # Things a dashboard may ask the source to do, by name.
    actions: dict[str, Callable[[Source, FetchContext, dict], Awaitable[object]]] = field(
        default_factory=dict
    )
    # Actions that only look something up. The copy held for the source is
    # still good after one of these, so it is kept.
    lookups: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Entry:
    """Result of the latest fetch attempt for one source."""

    key: str
    checked_at: float
    failed: bool
    data: object = None
    fetched_at: float | None = None
    error: str | None = None


class SourceError(Exception):
    """A source has no data to serve; the message says why."""


def key_digest(key: str) -> str:
    """Stands in for a key on disk; keys can be URLs with secrets in them."""
    return hashlib.sha256(key.encode()).hexdigest()


def copy_name(values: dict) -> str:
    """Tells the copies of one source apart for a display, without saying what
    the values are: empty for the plain copy."""
    return key_digest(json.dumps(values, sort_keys=True))[:12] if values else ""


# The longest a source may be told to wait between two requests.
MOST_GAP_SECONDS = 10

# The numbers of a source that keeps history are noted this often at most.
HISTORY_SECONDS = 60
# A copy kept from the last run of the server is shown for no longer than this.
REMEMBERED_SECONDS = 24 * 3600


class SourceCache:
    """Fetched data per source. A source with `persist = true` in the config also
    keeps its copy in `cache_dir`, so a restart does not fetch it again; that is
    for APIs that charge per request."""

    def __init__(
        self,
        sources: dict[str, Source],
        providers: dict[str, Provider],
        context: FetchContext,
        cache_dir: Path,
    ) -> None:
        unknown = sorted({source.type for source in sources.values()} - providers.keys())
        if unknown:
            raise ValueError(f"Unknown source type in config: {', '.join(unknown)}")
        self.sources = sources
        self.providers = providers
        self.context = context
        self.cache_dir = cache_dir
        # Sources whose latest fetch failed, and why.
        self.problems: dict[str, str] = {}
        self.entries: dict[str, Entry] = {}
        # slot -> (source name, the display's own values, when last asked for)
        self.watched: dict[str, tuple[str, dict, float]] = {}
        # slot -> the refresh of it now under way
        self.refreshing: dict[str, asyncio.Task] = {}
        # slot -> a digest of the data last fetched, to tell when it changes
        self.fingerprints: dict[str, str] = {}
        # source -> when it was last asked, for one with `gap_seconds`
        self.asked: dict[str, float] = {}
        # source -> when its numbers were last put into the history store
        self.noted: dict[str, float] = {}
        # Called after a background refresh with the source's name, when the
        # data was fetched, and whether it differs from what was held.
        # The last word says which of the source's copies it was (copy_name).
        self.refreshed: Callable[[str, float, bool, str], Awaitable[None]] | None = None
        # Runs an action a source declares in the config, where the server
        # allows those: (source, context, action name, params).
        self.declared_actions: Callable[..., Awaitable[object]] | None = None
        # Lets a provider read another source (see providers/combine.py).
        self.context = FetchContext(
            client=context.client, variables=context.variables, read=self.get
        )
        # slot -> held while that copy is being fetched, so it is fetched once,
        # and how many hold it or wait for it
        self.locks: dict[str, tuple[asyncio.Lock, int]] = {}
        # source -> how many of its copies may be fetched at once
        self.gates = {name: self.gate_for(source) for name, source in sources.items()}
        for source in sources.values():
            if source.options.get("persist"):
                self.load_saved(source)
            else:
                self.remember(source.name)

    def replace(self, sources: dict[str, Source], variables: dict[str, object]) -> dict:
        """Take a newly read set of sources and variables without a restart.

        Returns the names added, removed and changed. Raises ValueError, and
        changes nothing, if a source names a type no provider handles.
        """
        unknown = sorted({source.type for source in sources.values()} - self.providers.keys())
        if unknown:
            raise ValueError(f"Unknown source type in config: {', '.join(unknown)}")
        added = sorted(sources.keys() - self.sources.keys())
        removed = sorted(self.sources.keys() - sources.keys())
        changed = sorted(
            name
            for name in sources.keys() & self.sources.keys()
            if sources[name] != self.sources[name]
        )
        # Whatever was fetched for a source that is gone or different is stale.
        stale = {*removed, *changed}
        for slot in [slot for slot in self.entries if slot.split("?")[0] in stale]:
            del self.entries[slot]
        for slot in [slot for slot in self.watched if slot.split("?")[0] in stale]:
            del self.watched[slot]
        for name in stale:
            self.problems.pop(name, None)
        self.sources = sources
        self.context = FetchContext(client=self.context.client, variables=variables, read=self.get)
        self.gates = {
            name: self.gates[name]
            if name in self.gates and name not in changed
            else self.gate_for(source)
            for name, source in sources.items()
        }
        for name in added:
            if sources[name].options.get("persist"):
                self.load_saved(sources[name])
            else:
                self.remember(name)
        for name in removed:
            state.let_go(f"source.{name}")
        return {"added": added, "removed": removed, "changed": changed}

    @staticmethod
    def gate_for(source: Source) -> asyncio.Semaphore:
        return asyncio.Semaphore(1 if source.options.get("gap_seconds") else FETCHES_AT_ONCE)

    @contextlib.asynccontextmanager
    async def turn(self, name: str, slot: str) -> AsyncIterator[None]:
        """Hold one copy of a source while it is fetched, and a place among the
        few of that source fetched at once."""
        lock, holders = self.locks.get(slot) or (asyncio.Lock(), 0)
        self.locks[slot] = (lock, holders + 1)
        try:
            async with lock, self.gates[name]:
                yield
        finally:
            # Kept only while somebody holds it or waits for it.
            holders = self.locks[slot][1] - 1
            if holders:
                self.locks[slot] = (lock, holders)
            else:
                del self.locks[slot]

    def remember(self, name: str) -> None:
        """Start with the copies the last run of the server held for a source,
        so a display has something to show at once after a restart, and keep
        this run's for the next. A copy read back is stale by its own time, so
        the first request for it also fetches it again."""
        before = state.recall(f"source.{name}", within=REMEMBERED_SECONDS)
        if isinstance(before, dict):
            for slot, saved in before.items():
                if slot.split("?")[0] == name and slot not in self.entries:
                    with contextlib.suppress(TypeError):
                        self.entries[slot] = Entry(**saved)
        state.keep(f"source.{name}", lambda: self.held_for(name), every=state.SLOW_SAVE_SECONDS)

    def held_for(self, name: str) -> dict | None:
        held = {
            slot: asdict(entry)
            for slot, entry in self.entries.items()
            if slot.split("?")[0] == name and entry.fetched_at is not None and not entry.failed
        }
        return held or None

    def saved_path(self, source: Source) -> Path:
        return self.cache_dir / f"{source.name}.json"

    def load_saved(self, source: Source) -> None:
        try:
            saved = json.loads(self.saved_path(source).read_text(encoding="utf-8"))
            self.entries[source.name] = Entry(**saved)
        except (OSError, ValueError, TypeError):
            return

    def save(self, source: Source, entry: Entry) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.saved_path(source).write_text(json.dumps(asdict(entry)), encoding="utf-8")

    def describe(self) -> list[dict]:
        return [
            {
                "name": source.name,
                "label": source.label,
                "kind": source.kind,
                "type": source.type,
                "refresh_seconds": source.refresh_seconds,
            }
            for source in self.sources.values()
        ]

    def is_current(self, entry: Entry | None, source: Source, key: str) -> bool:
        if entry is None or entry.key != key_digest(key):
            return False
        lifetime = source.refresh_seconds
        if entry.failed:
            lifetime = min(lifetime, FAILURE_RETRY_SECONDS)
        return time.time() - entry.checked_at < lifetime

    async def keep_gap(self, source: Source) -> None:
        """Wait until a source may be asked again, where its service refuses
        requests that come close together (`gap_seconds` in the config). Fetches
        of one source take turns, so the next in line waits here."""
        gap = source.options.get("gap_seconds")
        if not isinstance(gap, int | float) or gap <= 0:
            return
        since = time.monotonic() - self.asked.get(source.name, -MOST_GAP_SECONDS)
        await asyncio.sleep(max(0, min(gap, MOST_GAP_SECONDS) - since))
        self.asked[source.name] = time.monotonic()

    async def fetch(self, source: Source, key: str, previous: Entry | None) -> Entry:
        await self.keep_gap(source)
        now = time.time()
        provider = self.providers[source.type]
        try:
            data = await provider.fetch(source, self.context, key)
            entry = Entry(
                key=key_digest(key), checked_at=now, failed=False, data=data, fetched_at=now
            )
            if source.options.get("persist"):
                self.save(source, entry)
            return entry
        except (SourceError, httpx.HTTPError, ValueError, OSError) as error:
            # Keep serving the last good copy while the source is down.
            if (
                previous is not None
                and previous.key == key_digest(key)
                and previous.fetched_at is not None
            ):
                return Entry(
                    key=key_digest(key),
                    checked_at=now,
                    failed=True,
                    data=previous.data,
                    fetched_at=previous.fetched_at,
                )
            if isinstance(error, SourceError):
                reason = str(error)
            else:
                reason = f"Fetch failed: {type(error).__name__}"
            return Entry(key=key_digest(key), checked_at=now, failed=True, error=reason)

    def client_values(self, source: Source, params: dict) -> dict:
        """The request parameters this source accepts, checked for safe values."""
        allowed = source.options.get("client_variables", [])
        values = {name: value for name, value in params.items() if name in allowed}
        for name, value in values.items():
            if not CLIENT_VALUE_PATTERN.fullmatch(value):
                raise SourceError(f"Bad value for {name}")
        longest = source.options.get("client_text_length", MAX_CLIENT_TEXT)
        longest = min(int(longest), MOST_CLIENT_TEXT)
        for name in source.options.get("client_texts", []):
            text = str(params.get(name, ""))
            if not text:
                continue
            if len(text) > longest or not text.isprintable() or not text.strip("."):
                raise SourceError(f"Bad value for {name}")
            # Every character that means something in an address is encoded,
            # so whatever the words are they stay one value.
            values[name] = quote(text, safe="")
        return values

    def note(self, name: str, entry: Entry) -> None:
        """Keep the list of failing sources in step with the latest attempt."""
        self.problems.pop(name, None)
        if entry.failed:
            self.problems[name] = entry.error or "The last fetch failed; showing older data."

    def check_combined(self, source: Source) -> None:
        """A source made of others may not be made of another such, or of
        itself: reading it would wait on itself for ever."""
        for part in source.options.get("sources") or []:
            other = self.sources.get(str(part))
            if other is not None and other.type == source.type:
                raise SourceError(f"'{part}' is itself a combined source")

    async def get(self, name: str, params: dict | None = None) -> dict:
        """Latest data for a source. Raises KeyError if unknown, SourceError if unavailable.

        Whatever copy is held is returned at once. If it has gone stale it is
        refreshed in the background, so only a source with nothing yet to
        serve makes the caller wait for a fetch.
        """
        source = self.sources[name]
        if source.type == "combine":
            self.check_combined(source)
        values = self.client_values(source, params or {})
        key = self.providers[source.type].key(source, self.context, values)
        # Requests with their own values are cached apart from the plain one.
        slot = f"{name}?{key_digest(key)}" if values else name
        self.watched[slot] = (name, values, time.time())
        entry = self.entries.get(slot)
        servable = (
            entry is not None and entry.key == key_digest(key) and entry.fetched_at is not None
        )
        if not servable:
            async with self.turn(name, slot):
                entry = self.entries.get(slot)
                if not self.is_current(entry, source, key):
                    entry = await self.fetch(source, key, entry)
                    self.store(slot, entry)
        elif not self.is_current(entry, source, key):
            self.refresh_soon(slot)
        self.note(name, entry)
        if entry.fetched_at is None:
            raise SourceError(entry.error)
        return {
            "data": entry.data,
            "fetched_at": entry.fetched_at,
            "copy": copy_name(values),
        }

    async def start_standing(self) -> None:
        """Read once every source that says `always`: one that gathers what
        it serves over time (boats heard on a radio feed) and so has to be
        going before anybody looks. Called as the server starts and whenever
        the sources are reloaded."""
        for name, source in list(self.sources.items()):
            if source.options.get("always") is True:
                with contextlib.suppress(KeyError, SourceError):
                    await self.get(name)

    def store(self, slot: str, entry: Entry) -> bool:
        """Keep a fetched copy. True if its data differs from the copy before."""
        self.entries[slot] = entry
        if entry.fetched_at is None:
            return False
        self.note_history(slot, entry)
        digest = hashlib.sha256(
            json.dumps(entry.data, sort_keys=True, default=str).encode()
        ).hexdigest()
        changed = self.fingerprints.get(slot) not in (None, digest)
        self.fingerprints[slot] = digest
        return changed

    def note_history(self, slot: str, entry: Entry) -> None:
        """Put the numbers a source says to keep into the history store: from
        its plain copy only, when the copy is new, and no more often than its
        `history_seconds` (a minute unless it says otherwise)."""
        source = self.sources.get(slot)
        if source is None or source.options.get("history") is not True or entry.failed:
            return
        gap = source.options.get("history_seconds", HISTORY_SECONDS)
        gap = max(float(gap), 1) if isinstance(gap, int | float) else HISTORY_SECONDS
        if entry.fetched_at - self.noted.get(slot, 0) < gap:
            return
        self.noted[slot] = entry.fetched_at
        history.STORE.record_from(
            slot, source.options.get("history_fields"), entry.data, entry.fetched_at
        )

    def refresh_soon(self, slot: str) -> None:
        """Fetch a slot again in the background, unless that is already under way."""
        running = self.refreshing.get(slot)
        if running is None or running.done():
            self.refreshing[slot] = asyncio.create_task(self.refresh(slot))

    async def refresh(self, slot: str) -> None:
        name, values, _asked = self.watched[slot]
        source = self.sources.get(name)
        if source is None:
            return
        try:
            key = self.providers[source.type].key(source, self.context, values)
        except SourceError:
            return
        async with self.turn(name, slot):
            previous = self.entries.get(slot)
            if self.is_current(previous, source, key):
                return
            entry = await self.fetch(source, key, previous)
            changed = self.store(slot, entry)
        self.note(name, entry)
        if self.refreshed is not None and not entry.failed and entry.fetched_at is not None:
            await self.refreshed(name, entry.fetched_at, changed, copy_name(values))

    async def keep_warm(self) -> None:
        """Refresh every watched source as it goes stale, for the life of the
        server, and forget the ones nobody has asked for lately. A source is
        never fetched more often than its refresh_seconds, watched or not, and
        one marked persist (an API that charges per request) is only ever
        fetched when somebody asks."""
        while True:
            now = time.time()
            # A source that keeps history is read whether or not anybody is
            # looking, or its past would have holes wherever nobody was.
            for name, source in self.sources.items():
                if source.options.get("history") is True and not source.options.get("persist"):
                    self.watched[name] = (name, {}, now)
            for slot, (name, values, asked) in list(self.watched.items()):
                source = self.sources.get(name)
                watch = max(WATCH_SECONDS, WATCH_PERIODS * source.refresh_seconds) if source else 0
                if source is None or now - asked > watch:
                    del self.watched[slot]
                    continue
                if source.options.get("persist"):
                    continue
                try:
                    key = self.providers[source.type].key(source, self.context, values)
                except SourceError:
                    continue
                if not self.is_current(self.entries.get(slot), source, key):
                    self.refresh_soon(slot)
            # Copies made for values no display has sent lately are dropped.
            unwatched = [slot for slot in self.entries if "?" in slot and slot not in self.watched]
            for slot in unwatched[: max(len(unwatched) - MAX_VALUE_SLOTS, 0)]:
                del self.entries[slot]
                self.fingerprints.pop(slot, None)
            await asyncio.sleep(1)

    async def run_action(self, name: str, action: str, params: dict) -> object:
        """Run a provider action, then drop the cached copy so the next read is fresh.

        Raises KeyError if the source or the action is unknown.
        """
        source = self.sources[name]
        declared = source.options.get("actions")
        if action in self.providers[source.type].actions:
            handler = self.providers[source.type].actions[action]
            result = await handler(source, self.context, params)
        elif self.declared_actions and isinstance(declared, dict) and action in declared:
            # A request the config spells out (see providers/web.py).
            result = await self.declared_actions(source, self.context, action, params)
        else:
            raise KeyError(action)
        if action not in self.providers[source.type].lookups:
            self.forget(name)
        return result

    def only_looks(self, name: str, action: str) -> bool:
        """Whether an action only looks something up, and changes nothing."""
        source = self.sources.get(name)
        return source is not None and action in self.providers[source.type].lookups

    def forget(self, name: str) -> None:
        """Drop whatever is held for a source, so the next read fetches."""
        for slot in [slot for slot in self.entries if slot.split("?")[0] == name]:
            del self.entries[slot]
            self.fingerprints.pop(slot, None)
        # Only a source marked persist has a saved copy. Anything else in the
        # cache folder with this name is not the cache's to remove.
        if self.sources[name].options.get("persist"):
            self.saved_path(self.sources[name]).unlink(missing_ok=True)
