"""Calendar sources: an iCalendar (.ics) feed turned into a list of upcoming events.

Options: `url` (placeholders as for JSON sources), `days_ahead`, `days_behind`
(days before today to include, so a month on a wall calendar is whole) and
`max_events`.
Works with any calendar that publishes an .ics address, including the "secret
address in iCal format" of a Google Calendar.
"""

import asyncio
from datetime import date, datetime, time, timedelta

import icalendar
import recurring_ical_events

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source

DEFAULT_DAYS_AHEAD = 30
DEFAULT_MAX_EVENTS = 200
MAX_DAYS_BEHIND = 62
MAX_DESCRIPTION_LENGTH = 2000


def as_moment(value: date | datetime) -> datetime:
    """A timezone-aware datetime for sorting; plain dates count as local midnight."""
    if isinstance(value, datetime):
        return value.astimezone()
    return datetime.combine(value, time.min).astimezone()


def as_text(value: date | datetime) -> str:
    """ISO text: a full timestamp for timed events, YYYY-MM-DD for all-day ones."""
    if isinstance(value, datetime):
        return value.astimezone().isoformat()
    return value.isoformat()


def parse_events(text: str, days_ahead: int, max_events: int, days_behind: int = 0) -> dict:
    calendar = icalendar.Calendar.from_ical(text)
    today = datetime.combine(date.today(), time.min).astimezone()
    window_start = today - timedelta(days=days_behind)
    window_end = today + timedelta(days=days_ahead)
    events = []
    for component in recurring_ical_events.of(calendar).between(window_start, window_end):
        start = component["DTSTART"].dt
        end = component["DTEND"].dt if "DTEND" in component else start
        events.append(
            {
                "title": str(component.get("SUMMARY", "")) or "(No title)",
                "start": as_text(start),
                "end": as_text(end),
                "all_day": not isinstance(start, datetime),
                "location": str(component.get("LOCATION", "")),
                "description": str(component.get("DESCRIPTION", ""))[:MAX_DESCRIPTION_LENGTH],
                "sort_key": as_moment(start).timestamp(),
            }
        )
    events.sort(key=lambda event: (event["sort_key"], event["title"]))
    return {"name": str(calendar.get("X-WR-CALNAME", "")), "events": events[:max_events]}


async def fetch_calendar(source: Source, context: FetchContext, url: str) -> dict:
    response = await context.client.get(url)
    response.raise_for_status()
    return await asyncio.to_thread(
        parse_events,
        response.text,
        source.options.get("days_ahead", DEFAULT_DAYS_AHEAD),
        source.options.get("max_events", DEFAULT_MAX_EVENTS),
        min(source.options.get("days_behind", 0), MAX_DAYS_BEHIND),
    )


CALENDAR_PROVIDER = Provider(
    key=resolve_url, fetch=fetch_calendar, actions={"refresh": refresh_now}
)
