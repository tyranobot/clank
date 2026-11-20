"""Data sources: named, cached feeds that dashboards read at /api/data/<name>.

Each source in the config names a provider (its `type`). The provider knows how
to fetch the data; this module only decides when a cached copy is still good.
"""

import asyncio
import hashlib
import json
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

import httpx

# A failed fetch is retried after this long, however slow the source's refresh is.
FAILURE_RETRY_SECONDS = 60
# What a dashboard may send as the value of a client variable.
CLIENT_VALUE_PATTERN = re.compile(r"-?[A-Za-z0-9_.]{1,32}")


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
    options: dict


@dataclass(frozen=True)
class FetchContext:
    client: httpx.AsyncClient
    variables: dict[str, object]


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
        self.locks = {name: asyncio.Lock() for name in sources}
        for source in sources.values():
            if source.options.get("persist"):
                self.load_saved(source)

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
            {"name": source.name, "label": source.label, "kind": source.kind, "type": source.type}
            for source in self.sources.values()
        ]

    def is_current(self, entry: Entry | None, source: Source, key: str) -> bool:
        if entry is None or entry.key != key_digest(key):
            return False
        lifetime = source.refresh_seconds
        if entry.failed:
            lifetime = min(lifetime, FAILURE_RETRY_SECONDS)
        return time.time() - entry.checked_at < lifetime

    async def fetch(self, source: Source, key: str, previous: Entry | None) -> Entry:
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
        return values

    async def get(self, name: str, params: dict | None = None) -> dict:
        """Latest data for a source. Raises KeyError if unknown, SourceError if unavailable."""
        source = self.sources[name]
        values = self.client_values(source, params or {})
        key = self.providers[source.type].key(source, self.context, values)
        # Requests with their own values are cached apart from the plain one.
        slot = f"{name}?{key_digest(key)}" if values else name
        async with self.locks[name]:
            entry = self.entries.get(slot)
            if not self.is_current(entry, source, key):
                entry = await self.fetch(source, key, entry)
                self.entries[slot] = entry
        self.problems.pop(name, None)
        if entry.failed:
            self.problems[name] = entry.error or "The last fetch failed; showing older data."
        if entry.fetched_at is None:
            raise SourceError(entry.error)
        return {"data": entry.data, "fetched_at": entry.fetched_at}

    async def run_action(self, name: str, action: str, params: dict) -> object:
        """Run a provider action, then drop the cached copy so the next read is fresh.

        Raises KeyError if the source or the action is unknown.
        """
        source = self.sources[name]
        handler = self.providers[source.type].actions[action]
        result = await handler(source, self.context, params)
        for slot in [slot for slot in self.entries if slot.split("?")[0] == name]:
            del self.entries[slot]
        self.saved_path(source).unlink(missing_ok=True)
        return result
