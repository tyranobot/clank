"""Requests that outlive the page that made them.

A typed request, or one recorded with a tap, is answered as a stream of events
down the connection it was asked on. A phone drops that connection the moment
its owner looks at another app, and the work used to be dropped with it, a
dashboard half made. Here the work goes on by itself and what it says is kept,
so the display that asked can take it up again where it left off, and is sent
a notification if it is not there when the answer comes.

Each is kept only for a while after it is done. A display mostly has one; it has
two while something quick is asked during a long piece of work.
"""

import asyncio
import contextlib
import secrets
import time
from collections.abc import AsyncIterator, Callable

# An answer nobody came back for is let go of after this long.
KEEP_SECONDS = 600
# Said this often while he is quiet, so the connection is not dropped as idle.
NOTICE_SECONDS = 5
# More than any request has needed; past it only the end is kept.
MAX_EVENTS = 4000


class Errand:
    """One request, being worked on or lately done."""

    def __init__(self, client: str, asked: str) -> None:
        self.id = secrets.token_hex(6)
        self.client = client
        self.asked = asked
        self.began = time.time()
        self.ended = 0.0
        self.events: list[dict] = []
        self.moved = asyncio.Event()
        self.followers = 0
        self.stopped = False
        self.task: asyncio.Task | None = None

    @property
    def done(self) -> bool:
        return self.ended > 0

    def add(self, event: dict) -> None:
        if len(self.events) < MAX_EVENTS or event["type"] in ("done", "error"):
            self.events.append(event)
        moved, self.moved = self.moved, asyncio.Event()
        moved.set()

    async def follow(self, start: int = 0) -> AsyncIterator[dict]:
        """Its events from number `start` on, as they come, to the last. A
        follower that goes away leaves the work as it is."""
        self.followers += 1
        try:
            while True:
                moved = self.moved
                while start < len(self.events):
                    yield self.events[start]
                    start += 1
                if self.done:
                    return
                try:
                    await asyncio.wait_for(moved.wait(), NOTICE_SECONDS)
                except TimeoutError:
                    yield {"type": "working"}
        finally:
            self.followers -= 1


class Errands:
    def __init__(self, landed: Callable[[str, Errand], None]) -> None:
        # Told of each one that ends, with the display that asked.
        self.landed = landed
        self.known: dict[str, Errand] = {}
        # Every one being worked on, an earlier one of the same display's included.
        self.working: set[asyncio.Task] = set()

    def of(self, client: str, name: str = "") -> Errand | None:
        """A display's request by its id; without one, the one he is still at
        work on, or else the latest, if it is still worth telling."""
        for key, errand in list(self.known.items()):
            if errand.done and time.time() - errand.ended > KEEP_SECONDS:
                del self.known[key]
        if name:
            errand = self.known.get(name)
            return errand if errand is not None and errand.client == client else None
        own = [errand for errand in self.known.values() if errand.client == client]
        unfinished = [errand for errand in own if not errand.done]
        return (unfinished or own[-1:] or [None])[0]

    def start(self, client: str, asked: str, events: AsyncIterator[dict]) -> Errand:
        errand = Errand(client, asked)

        async def work() -> None:
            try:
                async for event in events:
                    errand.add(event)
            except asyncio.CancelledError:
                if not errand.stopped:
                    # Given up for something else that was asked.
                    errand.add({"type": "nothing"})
                raise
            except Exception:
                errand.add({"type": "error", "message": "Something went wrong. Please ask again."})
                raise
            finally:
                with contextlib.suppress(Exception):
                    await events.aclose()
                errand.ended = time.time()
                errand.moved.set()
                self.landed(client, errand)

        errand.task = asyncio.create_task(work())
        self.working.add(errand.task)
        errand.task.add_done_callback(self.working.discard)
        self.of(client)
        self.known[errand.id] = errand
        return errand

    async def stop(self, client: str, name: str = "") -> bool:
        """Stop what a display asked for. Whether there was anything to stop."""
        errand = self.of(client, name)
        if errand is None or errand.done or errand.task is None:
            return False
        errand.stopped = True
        errand.task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await errand.task
        return True

    def stop_all(self) -> None:
        for task in list(self.working):
            task.cancel()
