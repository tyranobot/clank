"""When to leave for what is next on the calendar.

Options:
  calendar        the calendar source to read (default "calendar")
  hours_ahead     how far ahead to look (default 8)
  margin_minutes  time to get out of the door and in at the other end (default 5)

For each coming event that has a place, the place is found on the map and the
drive from home is timed for arriving at the event's start, traffic as it is
expected to be then. Needs home_latitude, home_longitude and tomtom_api_key
under [variables]. Only the place's own words are sent to the map service,
never the event's title.

The data is {"events": [{id, title, start, starts, place, minutes, miles,
leave_at, leave}]}, soonest first: `leave_at` is a time an alert can watch
("within_minutes" with "time": "leave_at"), `leave` and `starts` the same
times as a person reads them. Events with no place, that last all day, that
are held online or that have begun are left out.
"""

import re
from collections import OrderedDict
from datetime import datetime, timedelta
from urllib.parse import quote

import httpx

from desk_display.sources import FetchContext, Provider, Source, SourceError

MAX_EVENTS = 3
MAX_PLACES_KEPT = 200
MAX_PLACE_LENGTH = 200
# A drive longer than this is a trip, not a time to leave the house.
MAX_DRIVE_SECONDS = 6 * 3600
# Nearer than this the event is at home, or as good as.
MIN_DRIVE_SECONDS = 120
TIMEOUT_SECONDS = 10
ONLINE = re.compile(
    r"https?://|\b(zoom|teams|meet\.google|webex|online|virtual|phone call)\b", re.IGNORECASE
)
# The search that knows places by name (a stadium, an airport) as well as by address.
FIND = "https://api.tomtom.com/search/2/search/{place}.json"
DRIVE = "https://api.tomtom.com/routing/1/calculateRoute/{home}:{there}/json"

# Where each place written on the calendar is: (latitude, longitude), or None
# for one the map does not know. Found once and kept while the server runs.
places: OrderedDict[str, tuple[float, float] | None] = OrderedDict()


async def ask(context: FetchContext, address: str, **params: object) -> dict:
    """One answer from the map service. What goes wrong is said without the
    address, which has the key in it."""
    try:
        reply = await context.client.get(address, params=params, timeout=TIMEOUT_SECONDS)
        reply.raise_for_status()
        return reply.json()
    except httpx.HTTPStatusError as error:
        raise SourceError(f"The map service answered {error.response.status_code}") from None
    except (httpx.HTTPError, ValueError):
        raise SourceError("The map service could not be reached") from None


async def find(context: FetchContext, place: str, key: str, home: tuple[float, float]):
    if place in places:
        places.move_to_end(place)
        return places[place]
    found = await ask(
        context,
        FIND.format(place=quote(place, safe="")),
        key=key,
        limit=1,
        lat=home[0],
        lon=home[1],
    )
    spot = (found.get("results") or [{}])[0].get("position") or {}
    where = (spot["lat"], spot["lon"]) if "lat" in spot and "lon" in spot else None
    places[place] = where
    while len(places) > MAX_PLACES_KEPT:
        places.popitem(last=False)
    return where


def clock(moment: datetime) -> str:
    return moment.strftime("%-I:%M %p")


async def fetch_leave_by(source: Source, context: FetchContext, key: str) -> object:
    values = context.variables
    try:
        home = (float(values["home_latitude"]), float(values["home_longitude"]))
        map_key = str(values["tomtom_api_key"])
    except (KeyError, TypeError, ValueError):
        raise SourceError(
            "Needs home_latitude, home_longitude and tomtom_api_key under [variables]"
        ) from None
    if context.read is None:
        raise SourceError("The calendar cannot be read here")
    try:
        calendar = (await context.read(str(source.options.get("calendar", "calendar"))))["data"]
    except KeyError:
        raise SourceError("The calendar source it names is not loaded") from None
    now = datetime.now().astimezone()
    until = now + timedelta(hours=float(source.options.get("hours_ahead", 8)))
    margin = timedelta(minutes=float(source.options.get("margin_minutes", 5)))
    coming = []
    for event in calendar.get("events", []) if isinstance(calendar, dict) else []:
        place = str(event.get("location") or "").strip()[:MAX_PLACE_LENGTH]
        if not place or event.get("all_day") or ONLINE.search(place):
            continue
        try:
            start = datetime.fromisoformat(str(event.get("start"))).astimezone()
        except ValueError:
            continue
        if now < start <= until:
            coming.append((start, place, event))
    events = []
    for start, place, event in sorted(coming, key=lambda one: one[0])[:MAX_EVENTS]:
        there = await find(context, place, map_key, home)
        if there is None:
            continue
        route = await ask(
            context,
            DRIVE.format(home=f"{home[0]},{home[1]}", there=f"{there[0]},{there[1]}"),
            key=map_key,
            traffic="true",
            travelMode="car",
            arriveAt=start.strftime("%Y-%m-%dT%H:%M:%S%z")[:-2] + ":" + start.strftime("%z")[-2:],
        )
        summary = ((route.get("routes") or [{}])[0]).get("summary") or {}
        seconds = summary.get("travelTimeInSeconds")
        if not isinstance(seconds, (int, float)):
            continue
        if not MIN_DRIVE_SECONDS <= seconds <= MAX_DRIVE_SECONDS:
            continue
        leave_at = start - timedelta(seconds=seconds) - margin
        events.append(
            {
                "id": f"{event.get('id', '')}@{start.isoformat()}",
                "title": str(event.get("title", "")),
                "start": start.isoformat(),
                "starts": clock(start),
                "place": place,
                "minutes": round(seconds / 60),
                "miles": round(float(summary.get("lengthInMeters", 0)) / 1609.344, 1),
                "leave_at": leave_at.isoformat(),
                "leave": clock(leave_at),
            }
        )
    return {"events": events}


def constant_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return ""


LEAVE_BY_PROVIDER = Provider(key=constant_key, fetch=fetch_leave_by)
