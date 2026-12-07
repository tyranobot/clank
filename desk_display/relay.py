"""What a display shows from other sites, fetched for it: map tiles and pictures.

A display normally fetches these itself. One that can reach this computer but
not the internet (a tablet whose only working route is the tailnet) asks here
instead, so its maps and team badges do not go missing.

Tiles come from one fixed site. A picture may come from any site on the
public internet, and only a picture is passed on: never a page, a script or a
drawing that could carry one. Everything is kept in memory only, up to a
fixed size, the least recently used going first; nothing is written to disk.
"""

import asyncio
import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from urllib.parse import quote, urljoin, urlsplit

import httpx

from desk_display.providers.web import is_public

TILE_SITE = "https://tiles.openfreemap.org/"
# The map's description, one tile of it, or a range of letters in one face.
TILE_PATH = re.compile(
    r"planet(/[A-Za-z0-9_]{1,40}/\d{1,2}/\d{1,8}/\d{1,8}\.pbf)?"
    r"|fonts/[A-Za-z0-9 ,]{1,120}/\d{1,5}-\d{1,5}\.pbf"
)
# Pictures made of dots only. An SVG can carry a script, so it is not passed on.
PICTURE_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif")
MAX_ITEM_BYTES = 4_000_000
MAX_KEPT_BYTES = 48_000_000
MAX_ADDRESS_LENGTH = 2000
MAX_HOPS = 4
TIMEOUT_SECONDS = 10
# A tile's address names its version, so it never changes; the description
# of the map and a picture may.
TILE_SECONDS = 7 * 86400
OTHER_SECONDS = 3600


class RelayError(Exception):
    """Why something could not be fetched, with the status to answer with."""

    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.status = status


@dataclass
class Fetched:
    body: bytes
    kind: str
    until: float
    seconds: int


class Relay:
    def __init__(self, client: httpx.AsyncClient) -> None:
        self.client = client
        self.kept: OrderedDict[str, Fetched] = OrderedDict()
        self.kept_bytes = 0

    def recall(self, address: str) -> Fetched | None:
        found = self.kept.get(address)
        if found is None:
            return None
        if found.until < time.time():
            self.forget(address)
            return None
        self.kept.move_to_end(address)
        return found

    def forget(self, address: str) -> None:
        gone = self.kept.pop(address, None)
        if gone is not None:
            self.kept_bytes -= len(gone.body)

    def keep(self, address: str, fetched: Fetched) -> None:
        self.forget(address)
        self.kept[address] = fetched
        self.kept_bytes += len(fetched.body)
        while self.kept_bytes > MAX_KEPT_BYTES and self.kept:
            self.forget(next(iter(self.kept)))

    async def get(self, address: str, anywhere: bool) -> tuple[bytes, str]:
        """The body and content type at an address. With `anywhere`, each
        address on the way is checked to be on the public internet, since a
        site may send the request on to one that is not."""
        for _ in range(MAX_HOPS):
            if anywhere and not await asyncio.to_thread(is_public, address):
                raise RelayError("Only addresses on the public internet can be fetched.", 400)
            try:
                async with self.client.stream(
                    "GET", address, follow_redirects=False, timeout=TIMEOUT_SECONDS
                ) as reply:
                    if reply.is_redirect and reply.headers.get("location"):
                        address = urljoin(address, reply.headers["location"])
                        if urlsplit(address).scheme != "https":
                            raise RelayError("Sent on to an address that is not https.")
                        continue
                    if reply.status_code != 200:
                        raise RelayError(f"The site answered {reply.status_code}.")
                    body = b""
                    async for piece in reply.aiter_bytes():
                        body += piece
                        if len(body) > MAX_ITEM_BYTES:
                            raise RelayError("Too large to pass on.")
                    kind = reply.headers.get("content-type", "").split(";")[0].strip().lower()
                    return body, kind
            except httpx.HTTPError as error:
                raise RelayError(f"Could not be fetched: {type(error).__name__}.") from None
        raise RelayError("Sent on too many times.")

    async def tile(self, path: str) -> Fetched:
        """Part of the map: its description, a tile, or letters for its names."""
        if not TILE_PATH.fullmatch(path):
            raise RelayError("Not a part of the map.", 404)
        address = TILE_SITE + quote(path)
        found = self.recall(address)
        if found is None:
            body, kind = await self.get(address, anywhere=False)
            seconds = OTHER_SECONDS if path == "planet" else TILE_SECONDS
            kind = "application/json" if path == "planet" else "application/x-protobuf"
            found = Fetched(body, kind, time.time() + seconds, seconds)
            self.keep(address, found)
        return found

    async def picture(self, address: str) -> Fetched:
        """A picture from anywhere on the public internet."""
        if len(address) > MAX_ADDRESS_LENGTH or urlsplit(address).scheme != "https":
            raise RelayError("A picture is asked for by its https address.", 400)
        found = self.recall(address)
        if found is None:
            body, kind = await self.get(address, anywhere=True)
            if kind not in PICTURE_TYPES:
                raise RelayError("That address did not give a picture.", 415)
            found = Fetched(body, kind, time.time() + OTHER_SECONDS, OTHER_SECONDS)
            self.keep(address, found)
        return found
