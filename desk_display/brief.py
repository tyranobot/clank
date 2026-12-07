"""The day in brief: what Clank is handed when someone says good morning.

One call gathers the weather, what is on the calendar, when to leave for it,
the drive to work, and the email waiting, each boiled down to the few facts
worth saying, so that he need not read five sources one after another. A
source that is not set up, or cannot be read just now, is simply left out.
"""

from collections.abc import Callable
from datetime import datetime, timedelta

# The sources read, by the names config.toml gives them.
SOURCES = ("weather", "calendar", "holidays", "leave_by", "commute_to_work", "mail")
MAX_EVENTS = 6
MAX_MAIL = 3
MAX_TEXT = 120
# The weather codes Open-Meteo gives (the WMO's), in words.
SKIES = {
    0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle",
    57: "freezing drizzle", 61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain",
    67: "freezing rain", 71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
    80: "light showers", 81: "showers", 82: "heavy showers", 85: "snow showers",
    86: "heavy snow showers", 95: "thunderstorms", 96: "thunderstorms with hail",
    99: "thunderstorms with hail",
}  # fmt: skip


def clock(moment: datetime) -> str:
    return moment.strftime("%-I:%M %p")


def weather(data: dict, now: datetime) -> dict | None:
    """Now, and the rest of today: high, low, and the likeliest rain or snow."""
    current = data.get("current") or {}
    if "temperature_2m" not in current:
        return None
    units = (data.get("current_units") or {}).get("temperature_2m", "")
    told = {
        "now": f"{round(current['temperature_2m'])}{units}",
        "feels_like": f"{round(current.get('apparent_temperature', current['temperature_2m']))}{units}",
        "sky": SKIES.get(current.get("weather_code"), ""),
    }
    hourly = data.get("hourly") or {}
    today = now.strftime("%Y-%m-%d")
    hours = [
        index
        for index, time in enumerate(hourly.get("time") or [])
        if str(time).startswith(today) and str(time)[11:13] >= now.strftime("%H")
    ]
    temperatures = [hourly["temperature_2m"][i] for i in hours if "temperature_2m" in hourly]
    if temperatures:
        told["high_rest_of_today"] = f"{round(max(temperatures))}{units}"
        told["low_rest_of_today"] = f"{round(min(temperatures))}{units}"
    chances = (
        [(hourly["precipitation_probability"][i] or 0, i) for i in hours]
        if ("precipitation_probability" in hourly)
        else []
    )
    if chances and max(chances)[0] >= 30:
        chance, index = max(chances)
        code = (hourly.get("weather_code") or [None] * (index + 1))[index]
        told["wet"] = (
            f"{round(chance)}% chance of {SKIES.get(code, 'rain')} around "
            f"{clock(datetime.fromisoformat(hourly['time'][index]))}"
        )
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


def gather(read: Callable[[str], object], now: datetime | None = None) -> dict:
    """The brief. `read` gives a source's data by name, or raises."""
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
    if "mail" in held and (found := mail(held["mail"])):
        told["mail"] = found
    return told
