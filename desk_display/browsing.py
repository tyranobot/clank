"""A web page read as a browser shows it.

Some pages are empty until a browser has run them: a shop's page for one
order is one. `shown` opens such a page in a headless browser, waits for it
to fill in, and returns what it then holds.

The page was written by somebody else and its address came out of an email,
so the browser is given as little as can be:

- It reaches the internet only through the `Gate` here, which carries secure
  connections to the public internet and nothing else: not this computer,
  the home network or the tailnet, whatever name a page gives for them.
- It starts with an empty profile each time and that is removed afterwards,
  so nothing a page sets is kept and nothing of the person's is there.
- It is given so long, so much from the network and so large a page, and is
  ended when any of the three runs out.

What comes back is text to take a few facts from. It is never acted on.
"""

import asyncio
import contextlib
import ipaddress
import logging
import shutil
import socket
import tempfile
from pathlib import Path
from typing import Self

log = logging.getLogger(__name__)

# What the browser is started with, after its own name. The page is run for
# as long as RUN_MS of its own clock and then written out.
RUN_MS = 12_000
FLAGS = (
    "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
    "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--disable-extensions", "--mute-audio", "--window-size=1100,1400",
    # Everything goes by the gate, this computer's own addresses included,
    # and nothing goes round it.
    "--proxy-bypass-list=<-loopback>",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    f"--virtual-time-budget={RUN_MS}", "--timeout=25000", "--dump-dom",
)  # fmt: skip
SHOW_SECONDS = 35
MAX_PAGE_BYTES = 6_000_000
# What one page may bring in through the gate, and how many lines it may
# hold open at once.
MAX_CARRIED_BYTES = 40_000_000
MAX_LINES = 60
ASK_SECONDS = 10
PROFILES = Path(__file__).resolve().parent.parent / ".cache" / "page-browser"


class BrowsingError(Exception):
    """A page could not be shown. The message is safe to log."""


class Gate:
    """The browser's one way out, for the length of one page.

    It is a forwarding proxy on this computer that carries secure connections
    (CONNECT to port 443) and refuses everything else. Each name is looked up
    here, every address it has must be on the public internet, and the line
    is opened to that address itself, so a name cannot come to mean somewhere
    nearer between the check and the connection."""

    def __init__(self) -> None:
        self.server: asyncio.Server | None = None
        self.left = MAX_CARRIED_BYTES
        self.lines: set[asyncio.Task] = set()
        self.refused = 0

    async def __aenter__(self) -> Self:
        self.server = await asyncio.start_server(self.arrived, "127.0.0.1", 0)
        return self

    async def __aexit__(self, *_: object) -> None:
        self.server.close()
        for line in list(self.lines):
            line.cancel()
        await asyncio.gather(*self.lines, return_exceptions=True)

    @property
    def address(self) -> str:
        return f"127.0.0.1:{self.server.sockets[0].getsockname()[1]}"

    def arrived(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        line = asyncio.create_task(self.carry(reader, writer))
        self.lines.add(line)
        line.add_done_callback(self.lines.discard)

    async def carry(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        onward = None
        try:
            asked = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), ASK_SECONDS)
            method, _, rest = asked.split(b"\r\n", 1)[0].decode("latin-1").partition(" ")
            target = rest.partition(" ")[0]
            host, _, port = target.rpartition(":")
            address = None
            if method == "CONNECT" and port == "443" and len(self.lines) <= MAX_LINES:
                address = await public_address(host.strip("[]"))
            if address is None:
                self.refused += 1
                writer.write(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                await writer.drain()
                return
            there, onward = await asyncio.wait_for(
                asyncio.open_connection(address, 443), ASK_SECONDS
            )
            writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
            await writer.drain()
            await asyncio.gather(self.pass_on(reader, onward), self.pass_on(there, writer))
        except (OSError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            for one in (writer, onward):
                if one is not None:
                    one.close()

    async def pass_on(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        """Carry one direction of a line until it ends or the page has had
        all it may."""
        try:
            while self.left > 0 and (piece := await reader.read(65536)):
                self.left -= len(piece)
                writer.write(piece)
                await writer.drain()
        finally:
            writer.close()


async def public_address(host: str) -> str | None:
    """One address for `host`, if every address it has is on the public
    internet; otherwise none."""
    try:
        found = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        return None
    addresses = [entry[4][0] for entry in found]
    try:
        if not addresses or not all(ipaddress.ip_address(one).is_global for one in addresses):
            return None
    except ValueError:
        return None
    return addresses[0]


def tidy_profiles() -> None:
    """Remove any profile a browser left behind (the server was stopped
    while a page was being shown)."""
    shutil.rmtree(PROFILES, ignore_errors=True)


showing = asyncio.Lock()


async def shown(program: str, url: str) -> str:
    """The page at `url` once a browser has run it, as markup. One page is
    shown at a time."""
    if not url.startswith("https://"):
        raise BrowsingError("only secure pages are shown")
    async with showing, Gate() as gate:
        tidy_profiles()
        PROFILES.mkdir(parents=True, exist_ok=True)
        profile = tempfile.mkdtemp(dir=PROFILES)
        command = [
            program, *FLAGS, f"--user-data-dir={profile}", f"--proxy-server=http://{gate.address}",
            url,
        ]  # fmt: skip
        browser = None
        try:
            browser = await asyncio.create_subprocess_exec(
                *command,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            pieces, size = [], 0
            async with asyncio.timeout(SHOW_SECONDS):
                while piece := await browser.stdout.read(65536):
                    size += len(piece)
                    if size > MAX_PAGE_BYTES:
                        raise BrowsingError("the page was too large")
                    pieces.append(piece)
                await browser.wait()
        except OSError:
            raise BrowsingError(f"the browser could not be started ({program})") from None
        except TimeoutError:
            raise BrowsingError("the page took too long") from None
        finally:
            if browser is not None and browser.returncode is None:
                browser.kill()
                with contextlib.suppress(ProcessLookupError):
                    await browser.wait()
            shutil.rmtree(profile, ignore_errors=True)
        if not pieces:
            raise BrowsingError("the page came back empty")
        return b"".join(pieces).decode("utf-8", "replace")
