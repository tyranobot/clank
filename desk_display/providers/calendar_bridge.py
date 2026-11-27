"""Calendar sources read live from Google Calendar through the Apps Script
bridge (tools/google-calendar-bridge.gs), the same one the voice assistant's
calendar tools use. Unlike Google's .ics feed, which Google updates slowly, a
new or changed event shows as soon as the source is next read.

Options: `url` (the bridge's address, normally "{calendar_bridge_url}"),
`days_ahead`, `days_behind` (days before today to include, so a month on a
wall calendar is whole) and `max_events`. The data has the same shape as an "ics" source, and each event
also has the `id` the calendar knows it by and whether it is `recurring`.

A display can change the calendar too, through three actions, so that a tap on
a form does it in a second without a conversation with Clank:
  create  {title, start, end, all_day, location}
  update  {id, ...whatever of title, start, end, location should change}
  delete  {id}
Times are ISO 8601 with an offset; an all-day event takes plain dates, its end
not included. Changing or deleting a repeating event does so to every one.
"""

import re
from datetime import date, datetime, time, timedelta

import httpx

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

DEFAULT_DAYS_AHEAD = 30
DEFAULT_MAX_EVENTS = 200
MAX_DAYS_BEHIND = 62
MAX_DESCRIPTION_LENGTH = 2000
MAX_TITLE_LENGTH = 200
MAX_LOCATION_LENGTH = 300
MAX_ID_LENGTH = 300
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def describe(event: dict) -> dict:
    """One event from the bridge in the shape calendar widgets expect."""
    start = datetime.fromisoformat(event["start"]).astimezone()
    end = datetime.fromisoformat(event["end"]).astimezone()
    all_day = bool(event.get("all_day"))
    return {
        "id": event.get("id"),
        "recurring": bool(event.get("recurring")),
        "title": event.get("title") or "(No title)",
        # All-day events are plain dates; the end date is not included.
        "start": start.date().isoformat() if all_day else start.isoformat(),
        "end": end.date().isoformat() if all_day else end.isoformat(),
        "all_day": all_day,
        "location": event.get("location", ""),
        "description": event.get("description", "")[:MAX_DESCRIPTION_LENGTH],
        "sort_key": start.timestamp(),
    }


async def fetch_events(source: Source, context: FetchContext, url: str) -> dict:
    today = datetime.combine(date.today(), time.min).astimezone()
    days_ahead = source.options.get("days_ahead", DEFAULT_DAYS_AHEAD)
    days_behind = min(source.options.get("days_behind", 0), MAX_DAYS_BEHIND)
    request = {
        "action": "list",
        "start": (today - timedelta(days=days_behind)).isoformat(),
        "end": (today + timedelta(days=days_ahead)).isoformat(),
    }
    response = await context.client.post(url, json=request)
    response.raise_for_status()
    body = response.json()
    if not body.get("ok"):
        raise SourceError(str(body.get("error", "The calendar refused the request.")))
    events = sorted(
        (describe(event) for event in body["result"]),
        key=lambda event: (event["sort_key"], event["title"]),
    )
    max_events = source.options.get("max_events", DEFAULT_MAX_EVENTS)
    return {"name": source.label, "events": events[:max_events]}


async def send(source: Source, context: FetchContext, request: dict) -> dict:
    """Ask the bridge to change the calendar, and give back the event it names."""
    try:
        response = await context.client.post(resolve_url(source, context, {}), json=request)
        response.raise_for_status()
        body = response.json()
    except (httpx.HTTPError, ValueError):
        # Not the error's own text: it would include the secret address.
        raise SourceError("The calendar could not be reached.") from None
    if not body.get("ok"):
        raise SourceError(str(body.get("error", "The calendar refused that."))[:200])
    return describe(body["result"])


def moment(value: object, all_day: bool) -> str:
    """A start or an end as the bridge wants it, or a SourceError saying why not."""
    text = str(value)
    if all_day:
        if not DAY.match(text):
            raise SourceError("An all-day event takes dates like 2026-11-24.")
        return text
    try:
        when = datetime.fromisoformat(text)
    except ValueError:
        raise SourceError("That is not a time the calendar understands.") from None
    if when.tzinfo is None:
        raise SourceError("A time needs its offset from UTC.")
    return when.isoformat()


def span(params: dict, all_day: bool) -> dict:
    """The start and end among what was sent, checked; the end comes after the start."""
    found = {
        name: moment(params[name], all_day)
        for name in ("start", "end")
        if params.get(name) is not None
    }
    if len(found) == 2 and found["end"] <= found["start"] and not all_day:
        raise SourceError("It has to end after it starts.")
    if len(found) == 2 and found["end"] <= found["start"]:
        del found["end"]
    return found


def event_id(params: dict) -> str:
    wanted = params.get("id")
    if not isinstance(wanted, str) or not wanted or len(wanted) > MAX_ID_LENGTH:
        raise SourceError("Which event?")
    return wanted


async def create_event(source: Source, context: FetchContext, params: dict) -> dict:
    title = " ".join(str(params.get("title") or "").split())[:MAX_TITLE_LENGTH]
    if not title:
        raise SourceError("An event needs a name.")
    all_day = params.get("all_day") is True
    times = span(params, all_day)
    if "start" not in times or (not all_day and "end" not in times):
        raise SourceError("An event needs a start, and an end unless it lasts all day.")
    location = str(params.get("location") or "").strip()[:MAX_LOCATION_LENGTH]
    request = {"action": "create", "title": title, "all_day": all_day, "location": location}
    return await send(source, context, {**request, **times})


async def update_event(source: Source, context: FetchContext, params: dict) -> dict:
    request: dict = {"action": "update", "id": event_id(params)}
    if params.get("title") is not None:
        request["title"] = " ".join(str(params["title"]).split())[:MAX_TITLE_LENGTH]
        if not request["title"]:
            raise SourceError("An event needs a name.")
    if params.get("location") is not None:
        request["location"] = str(params["location"]).strip()[:MAX_LOCATION_LENGTH]
    request.update(span(params, params.get("all_day") is True))
    return await send(source, context, request)


async def delete_event(source: Source, context: FetchContext, params: dict) -> dict:
    return await send(source, context, {"action": "delete", "id": event_id(params)})


CALENDAR_BRIDGE_PROVIDER = Provider(
    key=resolve_url,
    fetch=fetch_events,
    actions={
        "refresh": refresh_now,
        "create": create_event,
        "update": update_event,
        "delete": delete_event,
    },
)
