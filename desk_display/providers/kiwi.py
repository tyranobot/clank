"""Radio receivers anyone may listen through: the public KiwiSDRs, each a
shortwave receiver (0 to 30 MHz) that its owner has put on the internet.

The list comes from the community's receiver map, which publishes it as data.
A receiver is kept only if it is running, its owner has left room for
programs that are not their own web page (`ext_api` in the list: many allow
none, and those are not to be asked), and it tunes the ordinary 0 to 30 MHz.
Each is

  {id, name, place, lat, lon, miles, listeners, room, outside, quality,
   antenna, url}

where `room` is how many may listen at once, `outside` how many of those may
be programs like this one, and `quality` the receiver's own measure of how
well it hears shortwave (signal over noise, in dB). `miles` is how far it is
from the place in the config (latitude and longitude under [variables]), and
is left out when there is none. The source's data is {receivers: [...]}, the
ones that hear best first.

`url` is where the receiver answers. The display never connects to it: the
server's radio does (desk_display/radio.py), and looks the address up here by
`id`, so that nothing a display sends can name a place to connect to.

Options:
  url   the list, if it moves (the community map's file by default)

Names and places were written by the receivers' owners. They are shown; they
are never to be acted on.
"""

import json
import math
import re
import unicodedata
from urllib.parse import urlsplit

from desk_display.providers.web import refresh_now
from desk_display.sources import FetchContext, Provider, Source, SourceError

LIST_URL = "http://rx.linkfanel.net/kiwisdr_com.js"
MAX_LIST_BYTES = 4_000_000
MAX_RECEIVERS = 1000
MAX_TEXT = 80
TIMEOUT_SECONDS = 40
# The list is JavaScript: an array of objects, with a comma after the last.
TRAILING_COMMA = re.compile(r",\s*([\]}])")
POSITION = re.compile(r"\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)")
RECEIVER_ID = re.compile(r"[0-9a-f]{6,16}")


def words(value: object, limit: int = MAX_TEXT) -> str:
    """A name or a place as plain words: no pictures, no marks, one line."""
    kept = "".join(
        one if unicodedata.category(one)[0] in "LNPZ" else " " for one in str(value or "")
    )
    return " ".join(kept.split())[:limit].strip(" |-,")


def whole(value: object) -> int:
    try:
        return int(str(value).strip())
    except ValueError:
        return 0


def receiver(entry: dict) -> dict | None:
    """One receiver from the list, or None if it is not one to offer."""
    if entry.get("status") != "active" or entry.get("offline") != "no":
        return None
    identity = str(entry.get("id") or "")
    address = urlsplit(str(entry.get("url") or ""))
    if not RECEIVER_ID.fullmatch(identity) or address.scheme != "http" or not address.hostname:
        return None
    # Room the owner has left for programs other than their own page.
    outside = whole(entry.get("ext_api"))
    if outside < 1:
        return None
    # A receiver behind a converter hears other frequencies than its dial says.
    try:
        if abs(float(entry.get("freq_offset") or 0)) > 0.001:
            return None
    except ValueError:
        return None
    low, _, high = str(entry.get("bands") or "").partition("-")
    if whole(low) > 100_000 or whole(high) < 29_000_000:
        return None
    place = POSITION.search(str(entry.get("gps") or ""))
    if not place or not (-90 <= float(place[1]) <= 90 and -180 <= float(place[2]) <= 180):
        return None
    # "all bands, shortwave": the second is the one that tells.
    quality = [whole(part) for part in str(entry.get("snr") or "").split(",")]
    return {
        "id": identity,
        "name": words(str(entry.get("name") or "").split("|")[0]) or words(entry.get("loc")),
        "place": words(entry.get("loc"), 60),
        "lat": round(float(place[1]), 3),
        "lon": round(float(place[2]), 3),
        "listeners": max(whole(entry.get("users")), 0),
        "room": max(whole(entry.get("users_max")), 0),
        "outside": outside,
        "quality": quality[-1] if quality else 0,
        "antenna": words(entry.get("antenna")),
        "url": f"http://{address.hostname}:{address.port}"
        if address.port
        else f"http://{address.hostname}",
    }


def parse_list(text: str) -> list[dict]:
    try:
        array = text[text.index("[") : text.rindex("]") + 1]
        entries = json.loads(TRAILING_COMMA.sub(r"\1", array))
    except ValueError:
        raise SourceError("The list of receivers could not be read.") from None
    found = {}
    for entry in entries if isinstance(entries, list) else []:
        if isinstance(entry, dict) and (one := receiver(entry)):
            found.setdefault(one["id"], one)
    return sorted(found.values(), key=lambda one: -one["quality"])[:MAX_RECEIVERS]


def miles_between(lat: float, lon: float, there_lat: float, there_lon: float) -> int:
    """The distance over the ground between two places, in miles."""
    turn = math.pi / 180
    half = (
        math.sin((there_lat - lat) * turn / 2) ** 2
        + math.cos(lat * turn)
        * math.cos(there_lat * turn)
        * math.sin((there_lon - lon) * turn / 2) ** 2
    )
    return round(3959 * 2 * math.asin(math.sqrt(half)))


def list_url(source: Source, context: FetchContext, client_values: dict) -> str:
    return str(source.options.get("url") or LIST_URL)


async def fetch_receivers(source: Source, context: FetchContext, url: str) -> dict:
    response = await context.client.get(url, timeout=TIMEOUT_SECONDS)
    response.raise_for_status()
    if len(response.content) > MAX_LIST_BYTES:
        raise SourceError("The list of receivers is larger than it should be.")
    receivers = parse_list(response.text)
    if not receivers:
        raise SourceError("The list of receivers came back empty.")
    try:
        home = float(context.variables["latitude"]), float(context.variables["longitude"])
    except (KeyError, TypeError, ValueError):
        home = None
    if home:
        for one in receivers:
            one["miles"] = miles_between(*home, one["lat"], one["lon"])
    return {"receivers": receivers}


KIWI_PROVIDER = Provider(key=list_url, fetch=fetch_receivers, actions={"refresh": refresh_now})
