"""The weather in words, for Clank to answer from.

A forecast arrives as columns of numbers, an hour to a row, with one code for
the whole of each day that is the worst it will see: a mild wet Thursday that
ends in an hour of flurries is marked snow. Read out like that it is wrong as
often as not. Here each day is told as a person would live it: morning,
afternoon, evening and night, when the rain or snow comes and goes, and which
way the temperature is heading.

Everything comes from Open-Meteo, which needs no key: the forecast the display
already holds for home, and by its place search for anywhere else.
"""

import re
from collections import Counter
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from urllib.parse import quote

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
SNOW = {71, 73, 75, 77, 85, 86}
ICE = {56, 57, 66, 67}
# An hour counts as wet when this likely, whatever its code says.
LIKELY = 45
# The parts of a day, by the hours they run from and to. The night is that
# day's, running on past midnight.
PARTS = {"morning": (6, 12), "afternoon": (12, 18), "evening": (18, 22), "night": (22, 30)}
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
# The furthest ahead a forecast is worth having.
MAX_DAYS = 16
# How many past years, and days either side, make "what it is usually like".
USUAL_YEARS = 5
USUAL_DAYS = 3
FORECAST = (
    "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
    "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m"
    "&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,snowfall_sum"
    "&hourly=temperature_2m,weather_code,precipitation_probability,precipitation,wind_speed_10m"
    "&timezone=auto&forecast_days=16&temperature_unit={temperature_unit}"
    "&wind_speed_unit={wind_speed_unit}&precipitation_unit={precipitation_unit}"
)
PAST = (
    "https://archive-api.open-meteo.com/v1/archive?latitude={lat}&longitude={lon}"
    "&start_date={start}&end_date={end}"
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum"
    "&timezone=auto&temperature_unit={temperature_unit}&precipitation_unit={precipitation_unit}"
)
PLACES = "https://geocoding-api.open-meteo.com/v1/search?name={name}&count=10&language=en"
# States and provinces as people write them short.
SHORT = {
    "al": "alabama", "ak": "alaska", "az": "arizona", "ar": "arkansas", "ca": "california",
    "co": "colorado", "ct": "connecticut", "de": "delaware", "dc": "district of columbia",
    "fl": "florida", "ga": "georgia", "hi": "hawaii", "id": "idaho", "il": "illinois",
    "in": "indiana", "ia": "iowa", "ks": "kansas", "ky": "kentucky", "la": "louisiana",
    "me": "maine", "md": "maryland", "ma": "massachusetts", "mi": "michigan", "mn": "minnesota",
    "ms": "mississippi", "mo": "missouri", "mt": "montana", "ne": "nebraska", "nv": "nevada",
    "nh": "new hampshire", "nj": "new jersey", "nm": "new mexico", "ny": "new york",
    "nc": "north carolina", "nd": "north dakota", "oh": "ohio", "ok": "oklahoma", "or": "oregon",
    "pa": "pennsylvania", "ri": "rhode island", "sc": "south carolina", "sd": "south dakota",
    "tn": "tennessee", "tx": "texas", "ut": "utah", "vt": "vermont", "va": "virginia",
    "wa": "washington", "wv": "west virginia", "wi": "wisconsin", "wy": "wyoming",
    "uk": "united kingdom", "usa": "united states", "us": "united states",
}  # fmt: skip


class ForecastError(ValueError):
    """The weather asked for cannot be had; the message is fit to say aloud."""


def hour_of_day(moment: datetime) -> str:
    """ "7 AM", "noon", "midnight"."""
    if moment.hour in (0, 12):
        return "noon" if moment.hour else "midnight"
    return moment.strftime("%-I %p")


def degrees(value: float, unit: str) -> str:
    return f"{round(value)}{unit}"


class Forecast:
    """One place's forecast, hour by hour."""

    def __init__(self, data: dict) -> None:
        hourly = data.get("hourly") or {}
        self.current = data.get("current") or {}
        self.daily = data.get("daily") or {}
        self.unit = (data.get("hourly_units") or {}).get("temperature_2m", "")
        self.depth = {"inch": "in", "mm": "mm"}.get(
            (data.get("hourly_units") or {}).get("precipitation", ""), ""
        )
        self.wind_unit = {"mp/h": "mph"}.get(
            unit := (data.get("hourly_units") or {}).get("wind_speed_10m", ""), unit
        )
        self.hours: list[dict] = []
        for index, time in enumerate(hourly.get("time") or []):
            row = {
                name: (hourly.get(column) or [None] * (index + 1))[index]
                for name, column in (
                    ("temperature", "temperature_2m"),
                    ("code", "weather_code"),
                    ("chance", "precipitation_probability"),
                    ("amount", "precipitation"),
                    ("wind", "wind_speed_10m"),
                )
            }
            if row["temperature"] is not None:
                self.hours.append({"at": datetime.fromisoformat(str(time)), **row})
        offset = data.get("utc_offset_seconds")
        # The time there, which is what "today" and "tonight" mean there.
        self.now = (
            datetime.now()
            if offset is None
            else (datetime.now(UTC) + timedelta(seconds=offset)).replace(tzinfo=None)
        )

    @property
    def last_day(self) -> date | None:
        return self.hours[-1]["at"].date() if self.hours else None

    def between(self, day: date, start: int, end: int, ahead: bool = True) -> list[dict]:
        """The hours of a day from `start` to `end` (past 24 is the next
        morning), leaving out, with `ahead`, those already over."""
        first = datetime(day.year, day.month, day.day) + timedelta(hours=start)
        last = first + timedelta(hours=end - start)
        hours = [hour for hour in self.hours if first <= hour["at"] < last]
        if ahead:
            this_hour = self.now.replace(minute=0, second=0, microsecond=0)
            hours = [hour for hour in hours if hour["at"] >= this_hour]
        return hours

    def kind(self, hour: dict) -> str:
        """What falls in an hour, if anything does: "rain", "snow", "ice" or
        "thunderstorms"."""
        code = hour["code"] or 0
        falling = code >= 51 or (hour["amount"] or 0) > 0
        if not falling and (hour["chance"] or 0) < LIKELY:
            return ""
        if code in SNOW:
            return "snow"
        if code in ICE:
            return "freezing rain"
        if code >= 95:
            return "thunderstorms"
        freezing = 32 if "F" in self.unit else 0
        return "snow" if hour["temperature"] <= freezing and code < 51 else "rain"

    def spells(self, hours: list[dict]) -> list[str]:
        """When it rains or snows in these hours, each spell in a few words."""
        spells: list[dict] = []
        for hour in hours:
            kind = self.kind(hour)
            if not kind:
                continue
            # An hour's break does not make two spells of it.
            if (
                spells
                and spells[-1]["kind"] == kind
                and hour["at"] - spells[-1]["to"] <= timedelta(hours=2)
            ):
                spell = spells[-1]
            else:
                spell = {"kind": kind, "from": hour["at"], "chance": 0, "amount": 0.0}
                spells.append(spell)
            spell["to"] = hour["at"]
            spell["chance"] = max(spell["chance"], hour["chance"] or 0)
            spell["amount"] += hour["amount"] or 0
        told = []
        for spell in spells:
            until = spell["to"] + timedelta(hours=1)
            words = f"{spell['kind']} around {hour_of_day(spell['from'])}"
            if until - spell["from"] > timedelta(hours=1):
                words = f"{spell['kind']} {hour_of_day(spell['from'])} to {hour_of_day(until)}"
            if spell["chance"] < 30 and spell["amount"] < (0.02 if self.depth == "in" else 0.5):
                # A trace: a few flakes nobody would call snow.
                continue
            sure = []
            if spell["chance"] >= 20:
                sure.append(f"{round(spell['chance'])}% chance")
            if spell["amount"] >= (0.05 if self.depth == "in" else 1):
                # Snow lies about ten times as deep as the water in it.
                deep = spell["amount"] * (10 if spell["kind"] == "snow" else 1)
                deep, unit = (
                    (deep / 10, "cm")
                    if spell["kind"] == "snow" and self.depth == "mm"
                    else (deep, self.depth)
                )
                of = "snow" if spell["kind"] == "snow" else "rain"
                sure.append(f"about {deep:.1g} {unit} of {of}")
            told.append(words + (f" ({', '.join(sure)})" if sure else ""))
        return told

    def stretch(self, hours: list[dict]) -> dict:
        """A part of a day: how warm, what sky, and what falls."""
        temperatures = [hour["temperature"] for hour in hours]
        low, high = min(temperatures), max(temperatures)
        skies = Counter(SKIES.get(hour["code"], "") for hour in hours if (hour["code"] or 0) < 51)
        told: dict = {
            "temperature": degrees(high, self.unit)
            if high - low < 3
            else f"{degrees(temperatures[0], self.unit)} going to {degrees(temperatures[-1], self.unit)}"
        }
        if skies:
            told["sky"] = skies.most_common(1)[0][0]
        if spells := self.spells(hours):
            told["falling"] = spells
        wind = max(hour["wind"] or 0 for hour in hours)
        if wind >= (20 if self.wind_unit == "mph" else 32):
            told["wind"] = f"up to {round(wind)} {self.wind_unit}"
        return told

    def day(self, day: date) -> dict:
        """A whole day, or what is left of today."""
        hours = self.between(day, 0, 24)
        if not hours:
            raise ForecastError("The forecast does not reach that day.")
        waking = self.between(day, 7, 22) or hours
        temperatures = [hour["temperature"] for hour in waking]
        high, low = max(temperatures), min(temperatures)
        told: dict = {
            "day": f"{day:%A, %B %-d}",
            "daytime_high": degrees(high, self.unit),
            "daytime_low": degrees(low, self.unit),
        }
        at_high = waking[temperatures.index(high)]["at"]
        if high - temperatures[-1] >= 12 and at_high.hour < 11 and day != self.now.date():
            told["note"] = "warmest early, then colder all day"
        for part, (start, end) in PARTS.items():
            if within := self.between(day, start, end):
                told[part] = self.stretch(within)
        told["rain_or_snow"] = self.spells(hours) or "none expected"
        return told

    def line(self, day: date) -> str:
        """A day in one line."""
        told = self.day(day)
        falling = told["rain_or_snow"]
        skies = Counter(
            SKIES.get(hour["code"], "")
            for hour in (self.between(day, 7, 22) or self.between(day, 0, 24))
            if (hour["code"] or 0) < 51
        )
        words = [f"{day:%A} high {told['daytime_high']}, low {told['daytime_low']}"]
        if skies:
            words.append(skies.most_common(1)[0][0])
        words.append("; ".join(falling) if isinstance(falling, list) else "dry")
        if "note" in told:
            words.append(told["note"])
        return ", ".join(words)

    def right_now(self) -> dict:
        current = self.current
        if "temperature_2m" not in current:
            return {}
        told = {
            "temperature": degrees(current["temperature_2m"], self.unit),
            "sky": SKIES.get(current.get("weather_code"), ""),
        }
        feels = current.get("apparent_temperature")
        if feels is not None and abs(feels - current["temperature_2m"]) >= 3:
            told["feels_like"] = degrees(feels, self.unit)
        return told

    def at_a_glance(self, days: int = 4) -> str:
        """Now and the next few days, in a few lines: what Clank has in mind
        when a conversation begins."""
        now = self.right_now()
        if not now or not self.hours:
            return ""
        feels = f", feeling like {now['feels_like']}" if "feels_like" in now else ""
        lines = [f"now {now['temperature']} and {now['sky']}{feels}"]
        for ahead in range(days):
            day = self.now.date() + timedelta(days=ahead)
            if self.last_day and day <= self.last_day and self.between(day, 0, 24):
                word = "rest of " if ahead == 0 else ""
                lines.append(word + self.line(day))
        return ". ".join(lines) + "."


def which_day(words: str, today: date) -> tuple[date, str]:
    """The day meant, and the part of it if one was named: "tomorrow
    morning", "Thursday", "tonight", "2026-12-25", "January 4"."""
    said = " ".join(re.sub(r"[^\w\s-]", " ", words.lower()).split())
    part = next((name for name in PARTS if name in said), "")
    if "tonight" in said:
        return today, "night" if "late" in said else "evening"
    if found := re.search(r"\d{4}-\d{2}-\d{2}", said):
        try:
            return date.fromisoformat(found.group()), part
        except ValueError:
            raise ForecastError("There is no such day.") from None
    if "day after tomorrow" in said:
        return today + timedelta(days=2), part
    if "tomorrow" in said:
        return today + timedelta(days=1), part
    for number, name in enumerate(WEEKDAYS):
        if name in said or name[:3] in said.split():
            ahead = (number - today.weekday()) % 7
            if "next" in said.split() and ahead < 7 - today.weekday():
                ahead += 7
            return today + timedelta(days=ahead), part
    if found := re.search(r"([a-z]{3,9}) (\d{1,2})", said):
        for form in ("%B %d", "%b %d"):
            try:
                moment = datetime.strptime(f"{found.group(1)} {found.group(2)} 2000", f"{form} %Y")
            except ValueError:
                continue
            day = moment.date().replace(year=today.year)
            return (day if day >= today else day.replace(year=today.year + 1)), part
    if said and not part and "today" not in said and "now" not in said:
        raise ForecastError("Give the day as a date, a weekday, today, tonight or tomorrow.")
    return today, part


def find_place(name: str, read: Callable[[str], dict]) -> dict:
    """A place by the name a person gives it: "Savannah, Georgia", "Tokyo".
    Of several of a name, the largest that fits whatever follows the comma."""
    town, _, rest = name.partition(",")
    found = read(PLACES.format(name=quote(town.strip()[:80]))).get("results") or []
    wanted = " ".join(rest.lower().replace(".", "").split())
    wanted = SHORT.get(wanted, wanted)
    if wanted:
        fits = [
            one
            for one in found
            if any(
                wanted in str(one.get(key, "")).lower() for key in ("admin1", "country", "admin2")
            )
        ]
        found = fits or found
    if not found:
        raise ForecastError(f"I cannot find a place called {name.strip()[:60]}.")
    best = max(found, key=lambda one: one.get("population") or 0)
    label = ", ".join(dict.fromkeys(str(best[key]) for key in ("name", "admin1") if best.get(key)))
    if best.get("country") not in (None, "United States"):
        label += f", {best['country']}"
    return {"label": label, "lat": best["latitude"], "lon": best["longitude"]}


def usual(day: date, place: dict, units: dict, read: Callable[[str], dict]) -> dict:
    """What a day too far off to forecast is usually like: the same week in
    each of the last few years."""
    last = date.today() - timedelta(days=7)
    years = [year for year in range(last.year - USUAL_YEARS, last.year + 1)]
    data = read(
        PAST.format(
            lat=place["lat"], lon=place["lon"],
            start=date(years[0], 1, 1), end=last, **units,
        )
    )  # fmt: skip
    daily = data.get("daily") or {}
    unit = (data.get("daily_units") or {}).get("temperature_2m_max", "")
    highs, lows, wet = [], [], []
    for at, high, low, fell in zip(
        daily.get("time") or [],
        daily.get("temperature_2m_max") or [],
        daily.get("temperature_2m_min") or [],
        daily.get("precipitation_sum") or [],
        strict=False,
    ):
        then = date.fromisoformat(at)
        near = min(
            abs((then - date(year, day.month, min(day.day, 28))).days)
            for year in (then.year - 1, then.year, then.year + 1)
        )
        if near <= USUAL_DAYS and high is not None and low is not None:
            highs.append(high)
            lows.append(low)
            wet.append((fell or 0) > (0.04 if units["precipitation_unit"] == "inch" else 1))
    if not highs:
        raise ForecastError("There is no record of that time of year there.")
    return {
        "day": f"{day:%A, %B %-d, %Y}",
        "too_far_to_forecast": "this is what that week was like in the last few years",
        "usual_high": degrees(sum(highs) / len(highs), unit),
        "usual_low": degrees(sum(lows) / len(lows), unit),
        "highs_ranged": f"{round(min(highs))} to {round(max(highs))}",
        "wet_days": f"{round(10 * sum(wet) / len(wet))} in 10",
    }


def answer(
    when: str,
    place: str,
    home: Callable[[], dict],
    units: dict,
    read: Callable[[str], dict],
) -> dict:
    """The weather on a day, at home or somewhere else. `home` gives the
    forecast the display holds; `read` fetches a public address as JSON."""
    where = find_place(place, read) if place.strip() else None
    data = read(FORECAST.format(lat=where["lat"], lon=where["lon"], **units)) if where else home()
    forecast = Forecast(data)
    if not forecast.hours:
        raise ForecastError("The forecast could not be read just now.")
    today = forecast.now.date()
    told: dict = {"place": where["label"] if where else "home"}
    said = when.lower().strip()
    if said in ("week", "this week", "the week", "next few days", "weekend", "this weekend"):
        first = (5 - today.weekday()) % 7 if "weekend" in said and today.weekday() < 5 else 0
        count = 2 if "weekend" in said and today.weekday() != 6 else 1 if "weekend" in said else 7
        days = [today + timedelta(days=first + ahead) for ahead in range(count)]
        told["days"] = [forecast.line(day) for day in days if day <= forecast.last_day]
        return told
    day, part = which_day(when, today)
    if day < today:
        raise ForecastError("That day is over; this only looks ahead.")
    if day > forecast.last_day and (day - today).days < MAX_DAYS:
        # Home is held a week ahead; the rest is asked for.
        spot = where or {"lat": data["latitude"], "lon": data["longitude"]}
        forecast = Forecast(read(FORECAST.format(lat=spot["lat"], lon=spot["lon"], **units)))
    if not forecast.last_day or day > forecast.last_day:
        spot = where or {"lat": data["latitude"], "lon": data["longitude"]}
        return {**told, **usual(day, spot, units, read)}
    if day == today and not part:
        told["right_now"] = forecast.right_now()
    if part:
        start, end = PARTS[part]
        hours = forecast.between(day, start, end)
        if not hours:
            raise ForecastError(f"This {part} is over.")
        return {**told, "day": f"{day:%A, %B %-d}, {part}", **forecast.stretch(hours)}
    return {**told, **forecast.day(day)}
