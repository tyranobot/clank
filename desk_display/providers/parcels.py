"""Parcels on their way, worked out from order and shipping emails.

The mail bridge (tools/google-mail-bridge.gs) is asked for recent email whose
subject speaks of an order, a shipment or a delivery; each such email is read
once and a few facts are taken from it by the patterns below. No model reads
the mail, and what is kept is only those facts: the words of an email are
dropped as soon as it has been read.

Emails about the same order (or the same tracking number) are one parcel:

  {id, shop, items: [text], pieces, arrived_pieces,
   status: "ordered" | "shipped" | "out" | "delivered",
   late: whether a delay was told, stale: no news for weeks,
   arriving: "2026-12-16" or null, delivered: when, or null,
   carrier, tracking, track: an address to follow it at (made here, never
   taken from an email), order, to: a first name, place: "Springfield, IL",
   mine: true when it is going to the person's own town (null when no email
   said where), marked: the person said it arrived, assumed: nobody said so
   and it is taken to have (why: "out", "due" or "transit"), held: the person
   said it has not come,
   checked: when the shop's own page for the order was last read, or null,
   page_says: its words for where the parcel is ("Arrives Dec 21"),
   steps: [{status, at}], updated, emails}

and the source's data is {name, home, parcels: [...], counts, reading,
following}, the parcels still to come first, soonest first. `reading` is how
many emails are still to be read after a restart; they are read over the
next few fetches. `following` is how many orders' own pages are being read.

An email is a moment, and many shops write once and never again. Where an
email links to the shop's own page for the order, and it is of a kind that
is understood, that page is read every half hour in the background and what
it says now (shipped, the day due, the carrier, delivered) is laid over what
the emails said: providers/order_pages.py has the how and the limits.

Options:
  url      the mail bridge's address, normally "{mail_bridge_url}"
  days     how far back to look (45)
  skip     senders to leave out, as parts of their addresses (["doordash"])
  browser  the browser that order pages are read with ("google-chrome", or
           the whole path to one). Without it no page is followed

`parcels_home` under [variables] in config.local.toml names the town or towns
parcels to the person themselves go to ("Springfield" or ["Springfield, IL"]);
without it nothing is marked as theirs or as someone else's.

Most shops never write to say a parcel came, so one is taken to have come
when what was said leaves little doubt: a day after it was out for delivery,
a day after the day it was due (three if no email said it had shipped), or a
week after it shipped with no day given. The "arrived" action is for a tap
on a display, where the person knows better: {id} says it came, {id, came:
false} that it has not, {id, undo: true} takes either back. What they said
is kept in .cache/parcels-marks.json, the newest 200.

Everything here was written by whoever sent the email. It is shown and read
out; it is never to be acted on.
"""

import asyncio
import hashlib
import itertools
import json
import logging
import re
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta
from email.utils import parseaddr
from pathlib import Path
from urllib.parse import quote

import httpx

from desk_display.providers import order_pages
from desk_display.providers.mail_bridge import tidy
from desk_display.providers.web import resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

log = logging.getLogger(__name__)

DEFAULT_DAYS = 45
MAX_DAYS = 90
# The bridge gives 30 conversations a search at most, so the days looked over
# are searched in pieces: the newest every time, the older ones now and then.
PAGE = 30
WINDOWS = (0, 4, 9, 16, 26, 45, 90)
NEWEST_SECONDS = 120
OLDER_SECONDS = 6 * 3600
TIMEOUT_SECONDS = 60
AT_ONCE = 2
# Emails read in one fetch; the rest wait for the next, so that a restart
# does not ask the bridge for everything at once.
MAX_READS = 30
# Searches of older days made in one fetch.
OLDER_AT_ONCE = 2
# Conversations the bridge may be asked for in any one minute, searches and
# readings together. Gmail refused a little over twice this.
A_MINUTE = 100
MAX_REMEMBERED = 400
MAX_PARCELS = 80
MAX_ITEMS = 6
MAX_TEXT = 80
MAX_STEPS = 8
# A parcel that came is shown this long; one with no news is called stale
# after these many days and forgotten when its emails pass out of the search.
DELIVERED_DAYS = 10
STALE_DAYS = 21
OVERDUE_DAYS = 7
# An order part of which came, with no word since, is taken to have come.
SETTLED_DAYS = 5
# When a parcel nobody called delivered is taken to have come: this long
# after it was out for delivery, after the day it was due (longer when no
# email said it had shipped), or after it shipped with no day given.
OUT_DAYS = 1
DUE_GRACE_DAYS = 1
UNSHIPPED_GRACE_DAYS = 3
TRANSIT_DAYS = 7
# While its own page, just read, still says a parcel is on its way, the
# parcel is not taken to have come until this long after it would have been.
PAGE_HOLDS_DAYS = 5
# How a mark begins when the person says a parcel has not come.
NOT_COME = "no "
# An order's emails are one parcel when they are this close together.
SAME_ORDER_DAYS = 14
MAX_ORDERS_IN_ONE = 6
LONG_NUMBER = 7
MAX_MARKS = 200
MAX_MARK_BYTES = 40_000
MARKS_FILE = Path(__file__).resolve().parent.parent.parent / ".cache" / "parcels-marks.json"

SEARCH = (
    "subject:(order OR ordered OR shipped OR shipment OR shipping OR delivered OR delivery"
    ' OR "on the way" OR "on its way" OR arriving OR tracking OR package OR parcel)'
    " -category:promotions -category:social -category:forums"
)
# Meals and groceries are ordered and delivered too, and are not parcels.
NOT_PARCELS = (
    "doordash", "ubereats", "uber.com", "grubhub", "instacart", "postmates", "seamless",
    "gopuff", "panerabread", "chipotle", "dominos", "pizzahut", "papajohns", "starbucks",
    "mcdonalds", "chick-fil-a", "toasttab", "slicelife", "opentable", "resy.com",
)  # fmt: skip
CARRIERS = {
    "usps.com": "USPS",
    "ups.com": "UPS",
    "fedex.com": "FedEx",
    "dhl.com": "DHL",
    "ontrac.com": "OnTrac",
    "lasership.com": "LaserShip",
}
CARRIER_WORDS = re.compile(r"\b(UPS|FedEx|USPS|DHL|OnTrac|LaserShip)\b", re.IGNORECASE)
# Where each carrier shows a parcel, with the number put in by this code.
TRACK = {
    "UPS": "https://www.ups.com/track?tracknum={}",
    "USPS": "https://tools.usps.com/go/TrackConfirmAction?tLabels={}",
    "FedEx": "https://www.fedex.com/fedextrack/?trknbr={}",
    "DHL": "https://www.dhl.com/us-en/home/tracking.html?tracking-id={}",
}
AMAZON_ORDER = "https://www.amazon.com/gp/your-account/order-details?orderID={}"

RANK = {"ordered": 1, "shipped": 2, "out": 3, "delivered": 4}
JUNK = re.compile(
    r"review|feedback|survey|rate your|how did|expectations|\d ?% off|\bsale\b|\bdeals?\b|coupon"
    r"|free shipping|pre-?order|last chance|gift guide|order now|order by|order today|sign-in"
    r"|pick-?up|curbside|no-contact|reservation|appointment|subscription|renew|invoice|receipt"
    r"|statement|return|refund",
    re.IGNORECASE,
)
CANCELED = re.compile(r"\bcancel(?:l)?ed\b|cancellation", re.IGNORECASE)
DELIVERED = re.compile(r"\bdelivered\b|has arrived|delivery complete", re.IGNORECASE)
NOT_YET_DELIVERED = re.compile(
    r"(?:to be|will be|expected to be|scheduled to be) delivered", re.IGNORECASE
)
OUT = re.compile(r"out for delivery", re.IGNORECASE)
SHIPPED = re.compile(
    r"\bshipped\b|on (?:the|its) way|shipment|shipping (?:confirmation|update)|in transit"
    r"|tracking (?:number|info|update)|expected delivery|dispatched|is headed",
    re.IGNORECASE,
)
SURELY_DELIVERED = re.compile(r"(?:was|has been|were|have been) delivered", re.IGNORECASE)
SURELY_SHIPPED = re.compile(
    r"(?:has|have|was|were|been|just) shipped|(?:is|are) on (?:the|its|their) way|in transit"
    r"|tracking number",
    re.IGNORECASE,
)
LATE = re.compile(
    r"delay|running (?:late|behind)|delivery estimate update|now arriving|rescheduled",
    re.IGNORECASE,
)
ORDERED = re.compile(
    r"\bordered\b|order\W{0,3}(?:\S+\W+){0,4}?(?:confirm|received|placed|processed|is being|ready)"
    r"|confirm(?:ed|ation)|thank(?:s| you) for (?:your|the) (?:order|purchase)"
    r"|(?:received|got) your (?:\S+ ){0,2}order|getting your (?:\S+ ){0,3}order ready",
    re.IGNORECASE,
)

LINK = re.compile(r"https?://[^\s<>()\"']+")
# Spaces of every kind, and the unseen characters email is padded with.
PADDING = re.compile(r"[ \t\u00a0\u00ad\u034f\u200b-\u200f\u2060\ufeff]+")
AMAZON_NUMBER = re.compile(r"\b\d{3}-\d{7}-\d{7}\b")
ORDER_NUMBER = re.compile(
    r"(?:order|confirmation|ref(?:erence)?)\s*(?:number|num|no\.?|id)?\s*[:#]?\s*#?\s*((?=(?:[A-Z0-9-]*\d){3})[A-Z0-9][A-Z0-9-]{3,24})\b",
    re.IGNORECASE,
)
UPS_NUMBER = re.compile(r"\b1Z[0-9A-Z]{16}\b")
USPS_NUMBER = re.compile(r"\b9[2-5]\d{18,20}\b")
FEDEX_NUMBER = re.compile(r"fedex[^\n]{0,80}?\b(\d{20}|\d{15}|\d{12})\b", re.IGNORECASE)
LINK_NUMBER = re.compile(
    r"[?&](?:track\w*|trknbr|tlabels\w*|inquirynumber\d?|tracking-id)=([A-Za-z0-9]{8,34})",
    re.IGNORECASE,
)
SAID_NUMBER = re.compile(
    r"tracking (?:number|no\.?|#|id|code)?\s*[:#]?\s*([A-Z0-9]{8,34})\b", re.IGNORECASE
)
AMAZON_TO = re.compile(r"^(.{1,40}?) - ([A-Z][A-Z .'-]{1,40}), ([A-Z]{2})$", re.MULTILINE)
TO_HEADING = re.compile(
    r"^(?:shipping address|ship(?:ping|ped)? to|deliver(?:ing|y)? (?:to|address)|recipient)\s*:?\s*(.*)$",
    re.IGNORECASE,
)
TOWN_LINE = re.compile(r"^(.+?),?\s+([A-Z]{2})\s+\d{5}(?:-\d{4})?$")
CARRIER_PLACE = re.compile(r"\bin ([A-Z][A-Z .'-]{1,40}), ([A-Z]{2}) \d{5}")
SENT_FROM = re.compile(r"(?:shipped from|shipper|sender)\s*:\s*([^\n]{2,40})", re.IGNORECASE)
AMAZON_ITEMS = re.compile(r"(\d+) items?: (.+)$")
AMAZON_ABOUT = re.compile(r"^[^:]{3,40}: (.+)$")
TIMES_LINE = re.compile(r"^(.{2,90}?)\s*(?:×|\bx)\s*(\d{1,3})$")
QUANTITY_LINE = re.compile(r"^(?:qty|quantity)\s*:?\s*(\d{1,3})$", re.IGNORECASE)

MONTHS = {
    name: number
    for number, names in enumerate(
        ("jan january", "feb february", "mar march", "apr april", "may", "jun june", "jul july",
         "aug august", "sep sept september", "oct october", "nov november", "dec december"),
        start=1,
    )
    for name in names.split()
}  # fmt: skip
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
DAY_WORD = (
    r"(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?"
    r"|sat(?:urday)?|sun(?:day)?)\b\.?"
)
MONTH_WORD = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?"
)
A_DAY = (
    rf"(?:(?P<word{{0}}>today|tonight|tomorrow|overnight)"
    rf"|(?:{DAY_WORD},?\s+)?(?P<month{{0}}>{MONTH_WORD})\s+(?P<day{{0}}>\d{{{{1,2}}}})(?:st|nd|rd|th)?"
    rf"(?:,?\s+(?P<year{{0}}>20\d\d))?"
    rf"|(?P<m{{0}}>\d{{{{1,2}}}})/(?P<d{{0}}>\d{{{{1,2}}}})(?:/(?P<y{{0}}>\d{{{{2,4}}}}))?"
    rf"|(?P<weekday{{0}}>{DAY_WORD}))"
)
ARRIVING = re.compile(
    r"(?:now arriving|arriving|arrives?|estimated (?:delivery|arrival)(?: date)?"
    r"|expected (?:delivery|arrival)(?: date)?|delivery (?:date|estimate)|scheduled delivery"
    r"|deliver(?:y|s|ed)? (?:by|on)|get it by|expects? to deliver(?: your package)?)"
    r"\s*:?\s*(?:by|on|is)?\s*"
    + A_DAY.format(1).replace("{{", "{").replace("}}", "}")
    + r"(?:\s*(?:-|–|to|and)\s*"
    + A_DAY.format(2).replace("{{", "{").replace("}}", "}")
    + r")?",
    re.IGNORECASE,
)

# What each email turned out to say, by conversation and how many messages it
# had then, so that one is read once. And what each search last found.
read_before: dict[tuple[str, int], list[dict]] = {}
listed_before: dict[tuple[str, int], tuple[float, list[dict]]] = {}
# What the bridge was asked for lately: (when, how many conversations).
spent: list[tuple[float, int]] = []


class Bridge:
    """The mail bridge, asked one thing at a time."""

    def __init__(self, context: FetchContext, url: str) -> None:
        self.client = context.client
        self.url = url

    async def ask(self, **request: object) -> object:
        try:
            response = await self.client.post(
                self.url, json=request, timeout=TIMEOUT_SECONDS, follow_redirects=True
            )
            response.raise_for_status()
            body = response.json()
        except (httpx.HTTPError, ValueError):
            raise SourceError("The mail bridge is not answering.") from None
        if not isinstance(body, dict) or not body.get("ok"):
            error = str(body.get("error", "")) if isinstance(body, dict) else ""
            if "Unknown action" in error:
                raise SourceError(
                    "The mail bridge needs updating before parcels can be followed. "
                    "See tools/google-mail-bridge.gs."
                )
            if "Quota" in error:
                raise SourceError("Gmail has been asked a lot this minute. It will be tried again.")
            raise SourceError("The mail bridge refused the request.")
        return body.get("result")


def words(value: object, limit: int = MAX_TEXT) -> str:
    """Text from an email, on one line and no longer than it may be."""
    return " ".join(str(value or "").split())[:limit].strip()


def named(text: str) -> str:
    """A place or a name written in capitals, as it is usually written."""
    return text.title() if text.isupper() else text


def shop_name(name: str, domain: str) -> str:
    """A sender's name as a shop's: REVOLVE as Revolve, but UPS as it is."""
    name = words(name.replace(".com", "") or domain, 40)
    return name.title() if name.isupper() and len(name) > 5 else name


def local(moment: str) -> datetime | None:
    try:
        return datetime.fromisoformat(moment).astimezone()
    except ValueError:
        return None


def a_day(found: re.Match, which: int, sent: date) -> date | None:
    """The day one half of a match of ARRIVING names, counted from the day
    the email was sent."""
    part = found.groupdict()
    if part[f"word{which}"]:
        return sent + timedelta(days=part[f"word{which}"].lower() in ("tomorrow", "overnight"))
    try:
        if part[f"month{which}"]:
            month = MONTHS.get(part[f"month{which}"].lower().rstrip("."))
            if not month:
                return None
            year = int(part[f"year{which}"] or sent.year)
            day = date(year, month, int(part[f"day{which}"]))
            if not part[f"year{which}"] and day < sent - timedelta(days=60):
                day = day.replace(year=year + 1)
            return day
        if part[f"m{which}"]:
            year = int(part[f"y{which}"] or sent.year)
            day = date(
                year + 2000 if year < 100 else year, int(part[f"m{which}"]), int(part[f"d{which}"])
            )
            if not part[f"y{which}"] and day < sent - timedelta(days=60):
                day = day.replace(year=day.year + 1)
            return day
    except ValueError:
        return None
    if part[f"weekday{which}"]:
        start = part[f"weekday{which}"].lower()[:3]
        wanted = next((at for at, name in enumerate(WEEKDAYS) if name.startswith(start)), None)
        if wanted is None:
            return None
        # A weekday named on that very weekday means a week on: today would
        # have been called today.
        ahead = (wanted - sent.weekday() - 1) % 7 + 1
        return sent + timedelta(days=ahead)
    return None


def arrival(text: str, sent: date) -> tuple[date, date] | None:
    """The days an email says a parcel is due between: the same day twice
    unless it gives a span."""
    for found in ARRIVING.finditer(text):
        days = [day for day in (a_day(found, 1, sent), a_day(found, 2, sent)) if day]
        days = [
            day for day in days if sent - timedelta(days=2) <= day <= sent + timedelta(days=120)
        ]
        if days:
            return min(days), max(days)
    return None


def status_within(text: str) -> str | None:
    """The stage the opening words of an email tell of. A confirmation says
    "we will write when it has shipped", so only plain statements count."""
    if SURELY_DELIVERED.search(text):
        return "delivered"
    if OUT.search(text):
        return "out"
    if SURELY_SHIPPED.search(text):
        return "shipped"
    if ORDERED.search(text):
        return "ordered"
    return None


def status_in(text: str) -> str | None:
    """The stage a subject line tells of."""
    if CANCELED.search(text):
        return "canceled"
    if DELIVERED.search(text) and not NOT_YET_DELIVERED.search(text):
        return "delivered"
    if OUT.search(text):
        return "out"
    if SHIPPED.search(text):
        return "shipped"
    if ORDERED.search(text):
        return "ordered"
    return None


def order_number(text: str) -> str | None:
    for found in ORDER_NUMBER.finditer(text):
        number = found[1].strip("-")
        if sum(one.isdigit() for one in number) >= 3:
            return number.upper()
    return None


def tracking(text: str, links: list[str]) -> tuple[str | None, str | None]:
    """A tracking number and whose it is, from the words and the links."""
    for link in links:
        found = LINK_NUMBER.search(link)
        host = link.split("/")[2].lower() if link.count("/") >= 2 else ""
        carrier = next((name for part, name in CARRIERS.items() if host.endswith(part)), None)
        if found and carrier:
            return found[1].upper(), carrier
    if found := UPS_NUMBER.search(text):
        return found[0], "UPS"
    if found := USPS_NUMBER.search(text):
        return found[0], "USPS"
    if found := FEDEX_NUMBER.search(text):
        return found[1], "FedEx"
    if (found := SAID_NUMBER.search(text)) and any(one.isdigit() for one in found[1]):
        line = text[max(0, found.start() - 60) : found.end() + 20]
        carrier = CARRIER_WORDS.search(line)
        return found[1].upper(), carrier[1] if carrier else None
    return None, None


def going_to(lines: list[str]) -> tuple[str, str]:
    """Who a shop's email says a parcel goes to, and their town: a first name
    and "Town, ST", never the street."""
    for at, line in enumerate(lines):
        heading = TO_HEADING.match(line)
        if not heading:
            continue
        block = [one for one in [heading[1], *lines[at + 1 : at + 8]] if one.strip("-=_ ")]
        if not block:
            continue
        name = block[0] if not any(one.isdigit() for one in block[0]) else ""
        for one in block[1:6]:
            town = TOWN_LINE.match(one)
            if town:
                first = name.split()[0] if name.split() else ""
                return words(named(first), 30), f"{words(named(town[1]), 40)}, {town[2]}"
    return "", ""


def things(lines: list[str]) -> tuple[list[str], int | None]:
    """What a shop's email lists as in the parcel, and how many pieces."""
    found: list[str] = []
    pieces = 0
    for at, line in enumerate(lines):
        name, count = "", 0
        if times := TIMES_LINE.match(line):
            name, count = times[1], int(times[2])
        elif (quantity := QUANTITY_LINE.match(line)) and at:
            name, count = lines[at - 1], int(quantity[1])
        name = words(name.strip("-•* "))
        if len(name) < 3 or name.lower() in (one.lower() for one in found):
            continue
        found.append(name if count < 2 else f"{count} × {name}"[:MAX_TEXT])
        pieces += count
    return found[:MAX_ITEMS], pieces or None


def understood(thread: dict, message: dict, skip: tuple[str, ...]) -> list[dict]:
    """What one email says about parcels: one entry for each order it speaks
    of, and none when it says nothing."""
    name, address = parseaddr(str(message.get("from", "")))
    domain = address.rpartition("@")[2].lower()
    if any(part in address.lower() for part in (*NOT_PARCELS, *skip)):
        return []
    sent = local(str(message.get("received", "")))
    if sent is None:
        return []
    subject = words(thread.get("subject"), 300)
    raw = tidy(str(message.get("text", "")), bool(message.get("was_page")))
    links = LINK.findall(raw)[:200]
    text = "\n".join(
        line
        for line in (PADDING.sub(" ", one).strip() for one in LINK.sub(" ", raw).split("\n"))
        if line
    )
    lines = text.split("\n")
    amazon = "amazon." in domain
    carrier_mail = next((name for part, name in CARRIERS.items() if domain.endswith(part)), None)

    late = bool(LATE.search(subject))
    if amazon:
        # Amazon's emails all carry the words of every stage; only the
        # subject says which one this is.
        status = status_in(subject)
    elif carrier_mail:
        status = status_within(text[:500]) or status_in(subject)
    else:
        status = status_in(subject) or status_within(text[:600])
        late = late or bool(LATE.search(text[:300]))
    if status is None and not late:
        return []

    def due(words_said: str) -> tuple[date, date] | None:
        return None if status == "delivered" else arrival(words_said, sent.date())

    said = {
        "at": sent,
        "status": status,
        "late": late,
        "thread": str(thread.get("id", "")),
        "amazon": amazon,
        "carrier_mail": bool(carrier_mail),
        "domain": ".".join(domain.split(".")[-2:]),
        "shop": "" if carrier_mail else shop_name(name, domain),
        "arriving": None,
        "order": None,
        "to": "",
        "place": "",
        "sent_from": "",
        "items": [],
        "pieces": None,
        "tracking": None,
        "carrier": None,
        # The shop's own page for the order, to be read for later news. It
        # opens the order, so it is kept here and goes nowhere else.
        "page": None,
    }
    if amazon:
        said["shop"] = "Amazon"
        pieces = None
        if found := AMAZON_ITEMS.search(subject):
            pieces = int(found[1])
            said["items"] = [words(one) for one in found[2].split(", ")][:MAX_ITEMS]
        elif found := AMAZON_ABOUT.match(subject):
            said["items"] = [words(one) for one in found[1].split(", ")][:MAX_ITEMS]
        # One email may cover several orders, each with its own day and
        # address written just above its number.
        each, start, seen = [], 0, set()
        for found in AMAZON_NUMBER.finditer(text):
            above, start = text[start : found.start()], found.end()
            if found[0] in seen:
                continue
            seen.add(found[0])
            one = {**said, "order": found[0], "arriving": due(above)}
            if to := AMAZON_TO.search(above):
                one["to"] = words(to[1].split()[0], 30)
                one["place"] = f"{words(named(to[2]), 40)}, {to[3]}"
            each.append(one)
        if len(each) == 1:
            each[0]["pieces"] = pieces
        # A box holding things from two orders names the second only in its
        # link; what it says goes for that order too.
        if each and status in ("shipped", "out", "delivered"):
            for number in AMAZON_NUMBER.findall(" ".join(links)):
                if number not in seen and len(each) < MAX_ORDERS_IN_ONE:
                    seen.add(number)
                    each.append({**each[0], "order": number, "pieces": None})
        return each[:MAX_ORDERS_IN_ONE]

    said["arriving"] = due(f"{subject}\n{text[:4000]}")
    said["tracking"], said["carrier"] = tracking(f"{subject}\n{text}", links)
    if carrier_mail:
        said["carrier"] = carrier_mail
        if found := SENT_FROM.search(text):
            said["sent_from"] = words(named(found[1]), 40)
        if found := CARRIER_PLACE.search(text):
            said["place"] = f"{words(named(found[1]), 40)}, {found[2]}"
    else:
        said["order"] = order_number(subject) or order_number(text[:6000])
        said["page"] = order_pages.shop_page(links)
        said["to"], said["place"] = going_to(lines)
        said["items"], said["pieces"] = things(lines)
    return [said]


def parcel_id(key: tuple) -> str:
    return hashlib.sha256("|".join(key).encode()).hexdigest()[:12]


def letters(place: str) -> str:
    return "".join(one for one in place.upper() if one.isalpha())


def is_home(place: str, homes: list[str]) -> bool | None:
    """Whether a parcel's town is one the person calls their own."""
    if not place or not homes:
        return None
    town, _, state = place.partition(",")
    for home in homes:
        home_town, _, home_state = home.partition(",")
        if letters(town) == letters(home_town) and (
            not home_state.strip() or letters(state) == letters(home_state)
        ):
            return True
    return False


def grouped(told: list[dict]) -> dict[tuple, list[dict]]:
    """What the emails said, put together parcel by parcel."""
    told = sorted(told, key=lambda said: said["at"])
    groups: dict[tuple, list[dict]] = {}
    by_number: dict[str, tuple] = {}
    loose = []
    for said in told:
        if said["carrier_mail"]:
            continue
        if said["order"]:
            # A long number is the same order whoever writes about it (a shop
            # and the firm that takes its payments); a short one is one
            # shop's own.
            long = len(said["order"]) >= LONG_NUMBER
            key = (
                "amazon" if said["amazon"] else "order" if long else said["domain"],
                said["order"],
            )
        elif said["tracking"]:
            key = ("track", said["tracking"])
        elif said["status"]:
            loose.append(said)
            continue
        else:
            continue
        groups.setdefault(key, []).append(said)
        if said["tracking"]:
            by_number.setdefault(said["tracking"], key)
    # An email that names no order belongs with the shop's one order of
    # those days, when there is just the one.
    for said in loose:
        near = [
            key
            for key, events in groups.items()
            if events[0]["domain"] == said["domain"]
            and abs((events[0]["at"] - said["at"]).days) <= SAME_ORDER_DAYS
        ]
        key = near[0] if len(near) == 1 else ("thread", said["thread"])
        groups.setdefault(key, []).append(said)
    # A carrier's own email joins the shop's parcel with that tracking number.
    for said in told:
        if said["carrier_mail"] and said["tracking"]:
            key = by_number.get(said["tracking"], ("track", said["tracking"]))
            groups.setdefault(key, []).append(said)
    return groups


def stage_of(key: tuple, stages: list[dict], quiet: int) -> tuple[str, int | None, int | None]:
    """How far a parcel has got, and for an order that comes in several
    boxes, how many pieces there are and how many have come."""
    status = max(stages, key=lambda said: RANK[said["status"]])["status"]
    if key[0] != "amazon":
        pieces = next((said["pieces"] for said in reversed(stages) if said["pieces"]), None)
        return status, pieces, None

    def boxes(wanted: tuple[str, ...]) -> list[dict]:
        seen = {said["thread"]: said for said in stages if said["status"] in wanted}
        return list(seen.values())

    ordered = max((said["pieces"] or 0 for said in boxes(("ordered",))), default=0)
    sent = sum(said["pieces"] or 1 for said in boxes(("shipped",)))
    came = boxes(("delivered",))
    arrived = sum(said["pieces"] or 1 for said in came)
    pieces = max(ordered, sent, arrived)
    if not came:
        return status, pieces or None, None
    last_sent = max((said["at"] for said in boxes(("shipped", "out"))), default=None)
    # An email that covers several orders does not say how many pieces of
    # each: after the last box left, it is taken to be about all of them.
    whole = arrived >= pieces or any(
        said["pieces"] is None and (last_sent is None or said["at"] >= last_sent) for said in came
    )
    if whole or quiet >= SETTLED_DAYS:
        return "delivered", pieces, pieces
    return "shipped", pieces, min(arrived, pieces)


def taken_to_have_come(
    status: str, stages: list[dict], due: date | None, dated: dict | None, now: datetime
) -> tuple[str, datetime] | None:
    """Whether a parcel nobody has called delivered has surely come by now,
    as (why, when): it was out for delivery a day ago and more, its day came
    and went, or it shipped with no day given and a week and more has passed."""

    def first(wanted: str) -> datetime | None:
        return next((said["at"] for said in stages if said["status"] == wanted), None)

    if status == "out":
        out = max(said["at"] for said in stages if said["status"] == "out")
        return ("out", out) if (now.date() - out.date()).days >= OUT_DAYS else None
    # A delay told with no new day: nothing can be counted on.
    if dated and dated["late"] and not dated["arriving"]:
        return None
    if due:
        grace = DUE_GRACE_DAYS if status == "shipped" else UNSHIPPED_GRACE_DAYS
        if (now.date() - due).days >= grace:
            return "due", datetime(due.year, due.month, due.day, 12).astimezone()
        return None
    shipped = first("shipped")
    if status == "shipped" and shipped and (now - shipped).days >= TRANSIT_DAYS:
        return "transit", shipped + timedelta(days=TRANSIT_DAYS)
    return None


def from_page(seen: dict, like: dict) -> dict:
    """What an order's own page says, as one more thing said of the parcel:
    dated when the page says it happened, or else when the page was first
    seen to say it."""
    day = seen["arriving"]
    return {
        **like,
        "at": seen["happened"] or datetime.fromtimestamp(seen["since"]).astimezone(),
        "status": seen["status"],
        "late": False,
        "thread": "",
        "carrier_mail": False,
        "arriving": (day, day) if day else None,
        "to": "",
        "place": "",
        "sent_from": "",
        "items": [],
        "pieces": None,
        "tracking": seen["tracking"],
        "carrier": seen["carrier"],
        "page": None,
        "shop": "",
        "seen": True,
    }


def gathered(
    told: list[dict],
    homes: list[str],
    marks: dict[str, str],
    days: int,
    reading: Callable[[str], dict | None] | None = None,
    to_follow: dict[str, tuple[str, str | None, bool]] | None = None,
) -> list[dict]:
    """Every parcel the emails speak of, each made of all that was said of
    it, and of what its own page says now where `reading` has that. The
    pages worth reading again are put in `to_follow`, soonest due first:
    for each, its link, the order's number and whether a slow watch will do.
    A link is not for a display, nor for Clank, so it goes nowhere else."""
    now = datetime.now().astimezone()
    parcels = []
    for key, events in grouped(told).items():
        events.sort(key=lambda said: said["at"])
        link = next((said["page"] for said in reversed(events) if said["page"]), None)
        seen = reading(order_pages.page_token(link)) if link and reading else None
        # What a page said lately outweighs an email; what it said long ago
        # (it can no longer be read) is one more thing that was said.
        fresh = bool(seen) and time.time() - seen["read"] < order_pages.FRESH_SECONDS
        if seen:
            shown = from_page(seen, events[0])
            # A page's times may be on the carrier's clock, not this one's:
            # a stage did not come before the emails about earlier stages,
            # nor after now.
            before = [
                said["at"]
                for said in events
                if said["status"] in RANK and RANK[said["status"]] < RANK[shown["status"]]
            ]
            shown["at"] = min(max([shown["at"], *before]), now)
            events.append(shown)
            events.sort(key=lambda said: said["at"])
        stages = [said for said in events if said["status"] in RANK]
        if not stages:
            continue
        canceled = [said for said in events if said["status"] == "canceled"]
        if canceled and canceled[-1]["at"] >= stages[-1]["at"]:
            continue
        last = events[-1]
        quiet = (now - last["at"]).days

        def latest(field: str, events: list[dict] = events) -> object:
            return next((said[field] for said in reversed(events) if said[field]), None)

        status, pieces, arrived = stage_of(key, stages, quiet)
        delivered = next(
            (said["at"] for said in reversed(stages) if said["status"] == "delivered"), None
        )
        identity = parcel_id(key)
        mark = marks.get(identity, "")
        # The person's word outweighs a guess either way: that it came, or
        # (after it was taken to have come) that it has not.
        held = mark.startswith(NOT_COME) and status != "delivered"
        marked = bool(mark) and not held and status != "delivered"
        dated = next((said for said in reversed(events) if said["arriving"] or said["late"]), None)
        on_the_page = (seen["arriving"], seen["arriving"]) if fresh and seen["arriving"] else None
        why = ""
        if marked:
            status, delivered = "delivered", local(mark) or now
        elif not held and status != "delivered":
            # Most shops never write to say a parcel came, so it is taken to
            # have come when what was said of it leaves little doubt.
            due = on_the_page or latest("arriving")
            guess = taken_to_have_come(status, stages, due[1] if due else None, dated, now)
            # A page that follows the parcel and still has it on its way is
            # believed over the guess, for some days.
            tracked = fresh and seen["status"] in ("shipped", "out")
            if guess and tracked and (now - guess[1]).days < PAGE_HOLDS_DAYS:
                guess = None
            if guess:
                why, delivered = guess
                status = "delivered"
        assumed = bool(why)
        if status != "delivered":
            delivered = None
        elif delivered is None:
            delivered = last["at"]
        if status == "delivered" and (now - delivered).days > DELIVERED_DAYS:
            continue
        if quiet > days:
            continue

        span = (on_the_page or latest("arriving")) if status != "delivered" else None
        earliest, arriving = span or (None, None)
        if status == "out" and arriving is None:
            # Out for delivery is due that day; later it is overdue.
            arriving = max(said["at"] for said in stages if said["status"] == "out").date()
        carrier = latest("carrier")
        number = latest("tracking")
        track = None
        if carrier in TRACK and number:
            track = TRACK[carrier].format(quote(str(number), safe=""))
        elif key[0] == "amazon":
            track = AMAZON_ORDER.format(key[1])
        items: list[str] = []
        for said in events:
            for item in said["items"]:
                if item.lower() not in (one.lower() for one in items):
                    items.append(item)
        steps = []
        # A page gives its times to the minute: within one minute, the
        # earlier stage comes first.
        in_order = sorted(
            stages,
            key=lambda said: (said["at"].replace(second=0, microsecond=0), RANK[said["status"]]),
        )
        for said in in_order:
            if not steps or steps[-1]["status"] != said["status"]:
                steps.append(
                    {"status": said["status"], "at": said["at"].isoformat(timespec="minutes")}
                )
        if marked:
            steps.append({"status": "delivered", "at": delivered.isoformat(timespec="minutes")})
        place = latest("place") or ""
        shop = next((said["shop"] for said in events if said["shop"]), "")
        parcels.append(
            {
                "id": identity,
                "shop": shop or (f"{carrier} parcel" if carrier else "A parcel"),
                "items": items[:MAX_ITEMS],
                "pieces": pieces,
                "arrived_pieces": arrived,
                "status": status,
                "late": bool(dated and dated["late"]) and status != "delivered",
                # No news for weeks, or due long ago: it most likely came
                # and nobody wrote to say so.
                "stale": status != "delivered"
                and not held
                and (
                    quiet >= STALE_DAYS
                    or (arriving is not None and (now.date() - arriving).days > OVERDUE_DAYS)
                ),
                # The day to count on, and where a span of days begins.
                "arriving": arriving.isoformat() if arriving else None,
                "arriving_from": earliest.isoformat()
                if earliest and earliest != arriving
                else None,
                "delivered": delivered.isoformat(timespec="minutes") if delivered else None,
                "carrier": carrier,
                "tracking": number,
                "track": track,
                "order": None if key[0] in ("track", "thread") else key[1],
                "to": latest("to") or "",
                "place": place,
                "sent_from": latest("sent_from") or "",
                "mine": is_home(place, homes),
                "marked": marked,
                # Nobody said it came: it is taken to have, and `why` says on
                # what grounds ("out", "due" or "transit"). `held` is the
                # person saying it has not, which stops it being taken so.
                "assumed": assumed,
                "why": why,
                "held": held,
                # When the shop's own page for the order was last read, and
                # its words for where the parcel is.
                "checked": datetime.fromtimestamp(seen["read"])
                .astimezone()
                .isoformat(timespec="minutes")
                if seen
                else None,
                "page_says": words(seen["says"], 40) if seen else "",
                "steps": steps[-MAX_STEPS:],
                "updated": last["at"].isoformat(timespec="minutes"),
                "emails": len(
                    {(said["thread"], said["at"]) for said in events if not said.get("seen")}
                ),
                # Taken out again below: the page to go on reading, and
                # whether a slow watch will do.
                "page": link
                if link and not marked and (assumed or status != "delivered")
                else None,
                "slow": status == "ordered",
            }
        )

    far = "9999"
    coming = sorted(
        (one for one in parcels if one["status"] != "delivered"),
        key=lambda one: (
            one["stale"],
            one["arriving"] or far,
            -RANK[one["status"]],
            one["updated"],
        ),
    )
    came = sorted(
        (one for one in parcels if one["status"] == "delivered"),
        key=lambda one: one["delivered"],
        reverse=True,
    )
    parcels = [*coming, *came][:MAX_PARCELS]
    for one in parcels:
        link, slow = one.pop("page"), one.pop("slow")
        if link and to_follow is not None:
            to_follow[order_pages.page_token(link)] = (link, one["order"], slow or one["stale"])
    return parcels


def counted(parcels: list[dict]) -> dict:
    today = date.today().isoformat()
    coming = [one for one in parcels if one["status"] != "delivered" and not one["stale"]]
    return {
        "coming": len(coming),
        "today": sum(one["arriving"] == today for one in coming),
        "not_shipped": sum(one["status"] == "ordered" for one in coming),
        "to_others": sum(one["mine"] is False for one in coming),
        "delivered": sum(one["status"] == "delivered" for one in parcels),
    }


def read_marks() -> dict[str, str]:
    """What the person has marked as arrived: {parcel id: when}."""
    try:
        if MARKS_FILE.stat().st_size > MAX_MARK_BYTES:
            return {}
        marks = json.loads(MARKS_FILE.read_text())
    except (OSError, ValueError):
        return {}
    if not isinstance(marks, dict):
        return {}
    return {str(key): str(value) for key, value in marks.items()}


def write_marks(marks: dict[str, str]) -> None:
    newest = dict(
        sorted(marks.items(), key=lambda item: item[1].removeprefix(NOT_COME))[-MAX_MARKS:]
    )
    MARKS_FILE.parent.mkdir(parents=True, exist_ok=True)
    MARKS_FILE.write_text(json.dumps(newest))


def options_of(source: Source, context: FetchContext) -> tuple[int, tuple[str, ...], list[str]]:
    try:
        days = min(max(int(source.options.get("days", DEFAULT_DAYS)), 1), MAX_DAYS)
    except (TypeError, ValueError):
        days = DEFAULT_DAYS
    skip = source.options.get("skip") or []
    skip = (
        tuple(str(one).lower() for one in skip if str(one).strip())
        if isinstance(skip, list)
        else ()
    )
    homes = context.variables.get("parcels_home") or []
    homes = [homes] if isinstance(homes, str) else homes
    homes = [str(one) for one in homes if str(one).strip()] if isinstance(homes, list) else []
    return days, skip, homes


def afford(cost: int) -> bool:
    """Whether the bridge may be asked for this much more in this minute,
    counted in conversations fetched; if so, it is counted as asked."""
    cutoff = time.time() - 60
    spent[:] = [(when, much) for when, much in spent if when > cutoff]
    if sum(much for _, much in spent) + cost > A_MINUTE:
        return False
    spent.append((time.time(), cost))
    return True


async def listed(bridge: Bridge, days: int, older: bool) -> tuple[list[dict], int]:
    """Every conversation the searches find, and how many searches are still
    to be made. The newest days are asked about every time; with `older`,
    so are a couple of the stretches of days before them, each of which is
    then good for hours. A search that cannot be made now is made up for
    from what it found last time."""
    edges = [edge for edge in WINDOWS if edge < days] + [days]
    found: dict[str, dict] = {}
    asked = waiting = 0
    for at, (newer, older_edge) in enumerate(itertools.pairwise(edges)):
        query = f"{SEARCH} newer_than:{older_edge}d" + (f" older_than:{newer}d" if newer else "")
        held = listed_before.get((bridge.url, at))
        fresh = held and time.time() - held[0] < (OLDER_SECONDS if at else NEWEST_SECONDS)
        wanted = not fresh and (not at or (older and asked < OLDER_AT_ONCE))
        # The very first search is made whatever has been spent: without it
        # there is nothing to show.
        if wanted and (afford(PAGE + 1) or (not at and held is None)):
            asked += bool(at)
            try:
                result = await bridge.ask(action="list", query=query, max=PAGE)
            except SourceError:
                if not at and held is None:
                    raise
            else:
                threads = result if isinstance(result, list) else []
                held = (time.time(), [one for one in threads if isinstance(one, dict)])
                listed_before[(bridge.url, at)] = held
        waiting += held is None
        for thread in held[1] if held else []:
            found.setdefault(str(thread.get("id", "")), thread)
    return list(found.values()), waiting


def slot(thread: dict) -> tuple[str, int]:
    """What a conversation is remembered by: itself, and how long it was."""
    return str(thread.get("id", "")), int(thread.get("messages") or 1)


def parcel_mail(threads: list[dict], skip: tuple[str, ...]) -> list[dict]:
    """The conversations worth reading, newest first, so that what is on its
    way now is known first."""
    wanted = []
    for thread in threads:
        sender = str(thread.get("from", "")).lower()
        subject = str(thread.get("subject", ""))
        if JUNK.search(subject) and not CANCELED.search(subject):
            continue
        if any(part in sender for part in (*NOT_PARCELS, *skip)):
            continue
        wanted.append(thread)
    wanted.sort(key=lambda thread: str(thread.get("received", "")), reverse=True)
    return wanted


async def read_some(bridge: Bridge, wanted: list[dict], skip: tuple[str, ...]) -> int:
    """Read what has not been read, as far as this minute allows, and say
    how many conversations are still unread."""
    unread = [thread for thread in wanted if slot(thread) not in read_before]
    limit = asyncio.Semaphore(AT_ONCE)

    async def read(thread: dict) -> None:
        async with limit:
            result = await bridge.ask(action="read", id=str(thread.get("id", "")))
        messages = result.get("messages") if isinstance(result, dict) else None
        told = []
        for message in messages if isinstance(messages, list) else []:
            if isinstance(message, dict):
                told += understood(thread, message, skip)
        read_before[slot(thread)] = told

    now = [thread for thread in unread[:MAX_READS] if afford(1)]
    # One that fails is simply still unread, and is tried at the next fetch.
    await asyncio.gather(*(read(one) for one in now), return_exceptions=True)
    while len(read_before) > MAX_REMEMBERED:
        read_before.pop(next(iter(read_before)))
    return sum(slot(thread) not in read_before for thread in wanted)


async def fetch_parcels(source: Source, context: FetchContext, url: str) -> dict:
    days, skip, homes = options_of(source, context)
    bridge = Bridge(context, url)
    # The newest days first, and what they hold read; older days only once
    # that is done, since Gmail allows an account only so much a minute.
    threads, searches = await listed(bridge, days, older=False)
    wanted = parcel_mail(threads, skip)
    unread = await read_some(bridge, wanted, skip)
    if not unread and searches:
        threads, searches = await listed(bridge, days, older=True)
        wanted = parcel_mail(threads, skip)
        unread = await read_some(bridge, wanted, skip)
    if wanted and unread == len(wanted):
        raise SourceError("Gmail has been asked a lot this minute. It will be tried again.")

    told = [said for thread in wanted for said in read_before.get(slot(thread), [])]
    follower = order_pages.FOLLOWER
    browser = source.options.get("browser")
    browser = browser.strip() if isinstance(browser, str) else ""
    to_follow: dict[str, tuple[str, str | None, bool]] = {}
    parcels = gathered(told, homes, read_marks(), days, follower.reading, to_follow)
    follower.follow(to_follow, browser)
    # A page that is due to be read is waited for a little, and the parcels
    # put together again with what it says.
    if await follower.first_look():
        parcels = gathered(told, homes, read_marks(), days, follower.reading)
    return {
        "name": source.label,
        "home": bool(homes),
        "parcels": parcels,
        "counts": counted(parcels),
        # How many orders' own pages are being read for later news.
        "following": len(follower.pages) if browser else 0,
        # Emails and searches still to come: after a restart the mailbox is
        # read a part at a time, the newest first.
        "reading": unread,
        "searching": searches,
    }


async def mark_arrived(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: the person says a parcel came; with `came` false, that one
    taken to have come has not; with `undo`, takes back either."""
    identity = str(params.get("id") or "")
    if not re.fullmatch(r"[0-9a-f]{12}", identity):
        raise SourceError("Which parcel?")
    marks = read_marks()
    when = datetime.now().astimezone().isoformat(timespec="minutes")
    if params.get("undo"):
        marks.pop(identity, None)
    elif params.get("came") is False:
        marks[identity] = NOT_COME + when
    else:
        marks[identity] = when
    write_marks(marks)
    return {"ok": True}


async def look_again(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: search the newest mail afresh on the next fetch."""
    for slot in [slot for slot in listed_before if slot[1] == 0]:
        del listed_before[slot]
    return {"ok": True}


PARCELS_PROVIDER = Provider(
    key=resolve_url,
    fetch=fetch_parcels,
    actions={"refresh": look_again, "arrived": mark_arrived},
)
