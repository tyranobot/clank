"""Calendar sources read live from Google Calendar through the Apps Script
bridge (tools/google-calendar-bridge.gs), the same one the voice assistant's
calendar tools use. Unlike Google's .ics feed, which Google updates slowly, a
new or changed event shows as soon as the source is next read.

Options: `url` (the bridge's address, normally "{calendar_bridge_url}"),
`days_ahead` and `max_events`. The data has the same shape as an "ics" source.
"""

from datetime import date, datetime, time, timedelta

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

DEFAULT_DAYS_AHEAD = 30
DEFAULT_MAX_EVENTS = 200
MAX_DESCRIPTION_LENGTH = 2000


def describe(event: dict) -> dict:
    """One event from the bridge in the shape calendar widgets expect."""
    start = datetime.fromisoformat(event["start"]).astimezone()
    end = datetime.fromisoformat(event["end"]).astimezone()
    all_day = bool(event.get("all_day"))
    return {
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
    window_start = datetime.combine(date.today(), time.min).astimezone()
    days_ahead = source.options.get("days_ahead", DEFAULT_DAYS_AHEAD)
    request = {
        "action": "list",
        "start": window_start.isoformat(),
        "end": (window_start + timedelta(days=days_ahead)).isoformat(),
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


CALENDAR_BRIDGE_PROVIDER = Provider(
    key=resolve_url, fetch=fetch_events, actions={"refresh": refresh_now}
)
