"""A shop's own page for one order, read for where the parcel has got to.

An order or shipping email often links to a page that shows the order as it
stands now: whether it has shipped, the day it is due, who is carrying it,
and when it came. An email is a moment; the page is kept up to date by the
shop and the carrier. The parcels source (providers/parcels.py) keeps the
link of each order that has such a page, and the `Follower` here reads those
pages in the background, each every half hour while its parcel is on the
way, so the newest word is already held when somebody looks.

Only pages of a kind that is understood are followed. Today that is one: the
order page of a shop run on Shopify, known by the shape of its address
(https://shop/.../orders/<token>/authenticate?key=...) and by the line
"Fulfillment status: ..." it shows. Any other link in an email is left
alone: one may just as well unsubscribe as show an order, and nothing here
guesses. Carriers' own tracking pages and Amazon's order pages are not
followed either: they answer a person who is signed in or a browser a person
is using, and nothing else.

A link is a key to the order's page, so it stays in this server's memory:
it is not written to disk, not served to a display and not shown to Clank.
The page is opened by desk_display/browsing.py, in a browser that can reach
the public internet only and keeps nothing; from what it shows, the few
facts below are taken by pattern and the rest is dropped. What a page says
is shown and read out. It is never acted on.
"""

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from bs4 import BeautifulSoup

from desk_display import browsing

log = logging.getLogger(__name__)

# How often a page is read: while its parcel is on the way, and while the
# order has not shipped yet, when little changes.
FOLLOW_SECONDS = 30 * 60
WAITING_SECONDS = 2 * 3600
# A page that could not be read is tried again sooner, a few times over.
RETRY_SECONDS = 5 * 60
MAX_FAILURES = 6
MAX_FOLLOWED = 12
# With nobody having looked at the parcels for this long, nothing is read.
IDLE_SECONDS = 24 * 3600
LOOK_SECONDS = 20
# How long what a page said goes on outweighing what emails say.
FRESH_SECONDS = 3 * 3600
MAX_SAID = 40
MAX_LINES = 600

SHOP_PAGE = re.compile(
    r"^https://[a-z0-9.-]+/(?:\d{1,20}/)?orders/([0-9a-f]{32})/authenticate\?[^\s#]*\bkey=",
    re.IGNORECASE,
)
SPACE = re.compile(r"\s+")
TITLE = re.compile(r"^Order (\S{1,40}) - .{1,80} - Account$")
STATUS = re.compile(r"^Fulfillment status:\s*(.{1,80})$", re.IGNORECASE)
MONTH = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
DAY = re.compile(rf"\b(?:(today|tomorrow)|{MONTH} (\d{{1,2}})(?:, (20\d\d))?)\b", re.IGNORECASE)
MOMENT = re.compile(
    rf"^{MONTH} (\d{{1,2}})(?:, (20\d\d))? at (\d{{1,2}}):(\d\d)\s*([AP]M)$", re.IGNORECASE
)
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
CARRIER = re.compile(r"\b(UPS|FedEx|USPS|DHL|OnTrac|LaserShip)\b", re.IGNORECASE)
CARRIER_NAMES = {
    name.lower(): name for name in ("UPS", "FedEx", "USPS", "DHL", "OnTrac", "LaserShip")
}
NUMBER = re.compile(r"^[A-Z0-9]{8,34}$")
# What the status line's words mean, tried in this order. A thing that was
# never posted ("Complete", a pickup) says nothing about a parcel.
MEANINGS = (
    ("delivered", re.compile(r"^delivered\b", re.IGNORECASE)),
    ("out", re.compile(r"out for delivery", re.IGNORECASE)),
    (
        "shipped",
        re.compile(
            r"^(?:arriv|on its way|on the way|in transit|shipped|expected|attempted)",
            re.IGNORECASE,
        ),
    ),
    ("ordered", re.compile(r"^(?:confirmed|preparing|processing|on hold)", re.IGNORECASE)),
)
RANK = {"ordered": 1, "shipped": 2, "out": 3, "delivered": 4}


def shop_page(links: list[str]) -> str | None:
    """The link to a shop's page for the order, if an email carries one of
    the kind that is followed."""
    return next((link for link in links if SHOP_PAGE.match(link)), None)


def page_token(link: str) -> str:
    """What a page is remembered by: the part of its address that is the
    same in every email about the order."""
    found = SHOP_PAGE.match(link)
    return found[1].lower() if found else ""


def same_order(wanted: str | None, shown: str | None) -> bool:
    """Whether the order a page shows is the one the emails spoke of, as far
    as can be told: the numbers agree, or one is the other with a shop's
    letters in front."""
    if not wanted or not shown:
        return True
    wanted, shown = (re.sub(r"[^a-z0-9]", "", one.lower()) for one in (wanted, shown))
    return bool(wanted) and bool(shown) and (wanted.endswith(shown) or shown.endswith(wanted))


def a_day(words: str, today: date, ahead: bool = True) -> date | None:
    """The day a status line names ("Arrives Dec 21", "Delivered Sep 28",
    "Arrives tomorrow"): the nearest such day to today, or, for something
    that has happened (`ahead` false), the nearest that is not still to come."""
    found = DAY.search(words)
    if not found:
        return None
    if found[1]:
        return today + timedelta(days=found[1].lower() == "tomorrow")
    try:
        month = MONTHS.index(found[2].lower()[:3]) + 1
        if found[4]:
            return date(int(found[4]), month, int(found[3]))
        near = [date(today.year + step, month, int(found[3])) for step in (-1, 0, 1)]
    except ValueError:
        return None
    if not ahead:
        near = [day for day in near if day <= today + timedelta(days=1)]
    return min(near, key=lambda day: abs((day - today).days))


def a_moment(line: str, today: date) -> datetime | None:
    """The time written under a status ("Dec 12 at 3:05 PM"), on this
    computer's clock, as the browser wrote it."""
    found = MOMENT.match(line)
    if not found:
        return None
    day = a_day(
        f"{found[1]} {found[2]}" + (f", {found[3]}" if found[3] else ""), today, ahead=False
    )
    hour = int(found[4]) % 12 + (12 if found[6].upper() == "PM" else 0)
    if day is None or hour > 23 or int(found[5]) > 59:
        return None
    return datetime(day.year, day.month, day.day, hour, int(found[5])).astimezone()


def lines_of(markup: str) -> list[str]:
    """The words a page shows, a line for each piece of it."""
    soup = BeautifulSoup(markup, "html.parser")
    for hidden in soup(["script", "style", "svg", "noscript", "template"]):
        hidden.decompose()
    lines = (SPACE.sub(" ", line).strip() for line in soup.get_text("\n").split("\n"))
    return [line for line in lines if line][:MAX_LINES]


def read_shop_page(markup: str, now: datetime) -> dict | None:
    """What a shop's order page says of the parcel, or nothing when it is
    not such a page (a sign-in is asked for, the order is gone):

      {order, status, says, arriving, happened, carrier, tracking}

    An order sent in several boxes shows a status for each; the parcel has
    got as far as the one furthest behind."""
    lines = lines_of(markup)
    today = now.date()
    order = next((found[1] for line in lines[:12] if (found := TITLE.match(line))), None)
    boxes = []
    for at, line in enumerate(lines):
        found = STATUS.match(line)
        if not found:
            continue
        says = found[1].strip()
        status = next((name for name, words in MEANINGS if words.search(says)), None)
        if status is None:
            continue
        box = {
            "status": status,
            "says": says[:MAX_SAID],
            "arriving": None,
            "happened": None,
            "carrier": None,
            "tracking": None,
        }
        day = a_day(says, today, ahead=status != "delivered")
        if status == "delivered" and day:
            box["happened"] = datetime(day.year, day.month, day.day, 12).astimezone()
        elif status in ("shipped", "out") and day and day >= today - timedelta(days=2):
            box["arriving"] = day
        # Below the status: when it was set, then who carries it and the
        # number, up to the next thing on the page.
        below = []
        for after in lines[at + 1 : at + 14]:
            if STATUS.match(after) or after.lower().startswith("order summary"):
                break
            below.append(after)
        for place, after in enumerate(below):
            if moment := a_moment(after, today):
                if status == "delivered" or box["happened"] is None:
                    box["happened"] = moment
            elif (carrier := CARRIER.search(after)) and len(after) <= 40 and not box["carrier"]:
                box["carrier"] = CARRIER_NAMES[carrier[1].lower()]
                number = next(
                    (one for one in below[place + 1 : place + 3] if NUMBER.match(one)), None
                )
                box["tracking"] = number
        boxes.append(box)
    if not boxes:
        return None
    behind = min(boxes, key=lambda box: RANK[box["status"]])
    due = [box["arriving"] for box in boxes if box["arriving"] and box["status"] != "delivered"]
    if behind["status"] != "delivered" and due:
        behind = {**behind, "arriving": max(due)}
    return {"order": order, **behind}


@dataclass
class Followed:
    """One page that is being followed, and the last thing it said."""

    link: str
    order: str | None
    waiting: bool
    said: dict | None = None
    # When it was last read well, when it first said what it says now, and
    # when it is next to be read.
    read: float = 0.0
    since: float = 0.0
    due: float = 0.0
    failures: int = 0
    done: bool = False


@dataclass
class Follower:
    """Reads the pages of the parcels on their way, in the background, for
    as long as somebody has looked at the parcels lately."""

    pages: dict[str, Followed] = field(default_factory=dict)
    program: str = ""
    asked: float = 0.0
    task: asyncio.Task | None = None
    told: bool = False
    woken: asyncio.Event = field(default_factory=asyncio.Event)
    caught_up: asyncio.Event = field(default_factory=asyncio.Event)

    def follow(self, wanted: dict[str, tuple[str, str | None, bool]], program: str) -> None:
        """Say which pages are wanted now: for each token, its link, the
        order's number as the emails gave it, and whether a slow watch will
        do (the order has not shipped). Pages no longer wanted are forgotten."""
        self.program, self.asked = program, time.time()
        wanted = dict(list(wanted.items())[:MAX_FOLLOWED])
        for token in [token for token in self.pages if token not in wanted]:
            del self.pages[token]
        for token, (link, order, waiting) in wanted.items():
            page = self.pages.get(token)
            if page is None:
                self.pages[token] = Followed(link=link, order=order, waiting=waiting)
            else:
                page.link, page.order, page.waiting = link, order, waiting
        if not program:
            return
        self.caught_up.clear()
        self.woken.set()
        if self.pages and (self.task is None or self.task.done()):
            self.task = asyncio.create_task(self.run())

    def reading(self, token: str) -> dict | None:
        """What a page last said, with when it was read and since when it
        has said so; nothing if it has never been read."""
        page = self.pages.get(token)
        if page is None or page.said is None:
            return None
        return {**page.said, "read": page.read, "since": page.since}

    async def first_look(self) -> bool:
        """Wait a little for any page that is due to be read (one never
        read, or all of them after a day with nobody looking), so that what
        is shown is what the pages say now. True if there was one."""
        if not self.program or self.next_up() is None:
            return False
        try:
            await asyncio.wait_for(self.caught_up.wait(), LOOK_SECONDS)
        except TimeoutError:
            pass
        return True

    def next_up(self) -> Followed | None:
        now = time.time()
        ready = [page for page in self.pages.values() if not page.done and page.due <= now]
        return min(ready, key=lambda page: page.due, default=None)

    async def run(self) -> None:
        """Read whichever page is due, one at a time, until there is
        nothing left to follow or nobody has looked for a day."""
        while self.pages and time.time() - self.asked < IDLE_SECONDS:
            page = self.next_up()
            if page is None:
                self.caught_up.set()
                self.woken.clear()
                try:
                    await asyncio.wait_for(self.woken.wait(), 30)
                except TimeoutError:
                    pass
                continue
            await self.look(page)
        self.caught_up.set()

    async def look(self, page: Followed) -> None:
        now = time.time()
        try:
            markup = await browsing.shown(self.program, page.link)
            said = await asyncio.to_thread(read_shop_page, markup, datetime.now().astimezone())
            if said is None:
                raise browsing.BrowsingError("it did not show an order")
            # The page must be this order's and no other.
            if not same_order(page.order, said["order"]):
                raise browsing.BrowsingError("it showed a different order")
        except browsing.BrowsingError as error:
            page.failures += 1
            page.due = now + RETRY_SECONDS * page.failures
            page.done = page.failures >= MAX_FAILURES
            if not self.told or page.done:
                self.told = True
                log.warning("an order page could not be read: %s", error)
            return
        said.pop("order")
        if page.said != said:
            page.since = now
        page.said, page.read, page.failures = said, now, 0
        page.done = said["status"] == "delivered"
        waiting = page.waiting and said["status"] == "ordered"
        page.due = now + (WAITING_SECONDS if waiting else FOLLOW_SECONDS)


FOLLOWER = Follower()
