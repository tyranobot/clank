"""The day in brief: what Clank is handed when someone says good morning, or
good night.

One call gathers the weather, what is on the calendar, when to leave for it,
the drive to work, and the email waiting, each boiled down to the few facts
worth saying, so that he need not read five sources one after another. A
source that is not set up, or cannot be read just now, is simply left out.
"""

import contextlib
from collections.abc import Callable
from datetime import datetime, timedelta

from desk_display.forecast import Forecast, ForecastError

# The sources read, by the names config.toml gives them.
SOURCES = ("weather", "calendar", "holidays", "leave_by", "commute_to_work", "mail")
MAX_EVENTS = 6
MAX_MAIL = 3
MAX_TEXT = 120


def clock(moment: datetime) -> str:
    return moment.strftime("%-I:%M %p")


def weather(data: dict, now: datetime) -> dict | None:
    """Now, what is left of today, and tomorrow."""
    forecast = Forecast(data)
    right_now = forecast.right_now()
    if not right_now or not forecast.hours:
        return None
    told = {"now": right_now}
    for word, day in (("rest_of_today", now), ("tomorrow", now + timedelta(days=1))):
        with contextlib.suppress(ForecastError):
            told[word] = forecast.line(day.date())
    return told


def events_on(data: dict, day: datetime) -> list[dict]:
    """A calendar's events on one day, as title, time and place."""
    found = []
    for event in data.get("events") or []:
        try:
            start = datetime.fromisoformat(str(event.get("start")))
        except ValueError:
            continue
        if start.tzinfo is not None:
            start = start.astimezone()
        if start.date() != day.date():
            continue
        told = {"title": str(event.get("title", ""))[:MAX_TEXT]}
        told["at"] = "all day" if event.get("all_day") else clock(start)
        if event.get("location"):
            told["place"] = str(event["location"])[:MAX_TEXT]
        found.append((bool(not event.get("all_day")), start.replace(tzinfo=None), told))
    return [told for _timed, _start, told in sorted(found, key=lambda one: one[:2])][:MAX_EVENTS]


def drive(data: dict) -> dict | None:
    routes = data.get("routes") or []
    if not routes or not isinstance(routes[0].get("seconds"), (int, float)):
        return None
    told = {"minutes": round(routes[0]["seconds"] / 60)}
    delay = routes[0].get("delay_seconds") or 0
    if delay >= 120:
        told["of_which_delay_minutes"] = round(delay / 60)
    return told


def mail(data: dict) -> dict | None:
    messages = data.get("messages")
    if not isinstance(messages, list):
        return None
    unread = [message for message in messages if message.get("unread")]
    return {
        "unread_important": len(unread),
        "newest_unread": [
            {
                "from": str(message.get("from", ""))[:60],
                "subject": str(message.get("subject", ""))[:MAX_TEXT],
            }
            for message in unread[:MAX_MAIL]
        ],
    }


def gather(
    read: Callable[[str], object], now: datetime | None = None, alarms: list[dict] | None = None
) -> dict:
    """The brief. `read` gives a source's data by name, or raises; `alarms`
    are the ones set, as the alarm clock describes them."""
    now = now or datetime.now()
    held = {}
    for name in SOURCES:
        try:
            data = read(name)
        except Exception:  # noqa: BLE001 - whatever is wrong with one source, the rest still serve
            data = None
        if isinstance(data, dict):
            held[name] = data
    told: dict = {"now": now.strftime("%A, %B %-d, %-I:%M %p")}
    if "weather" in held and (found := weather(held["weather"], now)):
        told["weather"] = found
    for word, day in (("today", now), ("tomorrow", now + timedelta(days=1))):
        events = events_on(held.get("calendar", {}), day)
        events += [{**event, "holiday": True} for event in events_on(held.get("holidays", {}), day)]
        if "calendar" in held or events:
            told[f"calendar_{word}"] = events
    leaving = (held.get("leave_by") or {}).get("events") or []
    if leaving:
        told["leave_by"] = [
            {key: one.get(key) for key in ("title", "starts", "leave", "minutes")}
            for one in leaving
        ]
    # The drive to work is news on a working morning and not otherwise.
    if now.weekday() < 5 and now.hour < 11 and (found := drive(held.get("commute_to_work", {}))):
        told["drive_to_work"] = found
    if alarms is not None:
        told["alarms_set"] = [
            {key: one.get(key) for key in ("when", "label", "repeat") if one.get(key)}
            for one in alarms
            if one.get("kind") == "alarm"
        ][:MAX_EVENTS]
    if "mail" in held and (found := mail(held["mail"])):
        told["mail"] = found
    return told


def weather_at_hand(data: dict) -> str:
    """The weather for the next days in a few lines, for the start of a
    conversation."""
    told = Forecast(data).at_a_glance()
    return f"The weather at home: {told}" if told else ""


def calendar_at_hand(data: dict, now: datetime | None = None) -> str:
    """What is on today and tomorrow, for the start of a conversation."""
    now = now or datetime.now()
    told = []
    for word, day in (("today", now), ("tomorrow", now + timedelta(days=1))):
        events = [
            f"{event['title']} ({event['at']}{', ' + event['place'] if 'place' in event else ''})"
            for event in events_on(data, day)
        ]
        told.append(f"{word} ({day:%A}): {'; '.join(events) if events else 'nothing'}")
    return (
        "The calendar, "
        + ". ".join(told)
        + ". (For other days, or if something was just added, look with the calendar tools.)"
    )
