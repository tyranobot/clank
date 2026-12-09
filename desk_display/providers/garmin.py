"""A person's own Garmin Connect data, through Garmin's Personal API.

The person makes a key on Garmin Connect's website (Settings, Personal API
Key) and puts it under [variables] as garmin_api_key. The key is exchanged
for a token that lasts a day. The token is kept in one small file,
.cache/garmin-token.json, so that a restart does not ask Garmin for another
(asked for many in a few minutes, its sign-in stops answering). Neither the
key nor the token is ever part of what a source serves or of an error's
words. The API only reads: nothing here can change anything on the account.

Options:
  part   which of the account's data this source serves:
         "today"       the day so far: steps, heart rate, stress and Body
                       Battery through the day, and last night's sleep
         "trends"      each day of the past year in a few numbers, with
                       overnight heart rate variability, VO2 max and weight
                       over the same year, the past three months of nights,
                       and fitness age
         "activities"  the latest recorded activities
  china  true for an account kept on Garmin's servers in China

Every length is in meters and every weight in kilograms, as Garmin gives
them; `units` is the measurement system the account is set to ("metric",
"statute_us", "statute_uk"), for a widget to turn them into what the person
reads. Moments are seconds since 1970. A figure the watch does not measure,
or has not sent yet, is null.

"today": {date, units, synced, steps: {value, goal, meters}, floors: {value,
goal}, calories: {total, active, resting}, intensity: {moderate, vigorous,
goal}, heart: {resting, week_resting, low, high, readings: [[moment, beats]]},
stress: {average, highest, word, rest, low, medium, high (seconds of each)},
battery: {now, high, low, charged, drained, at_wake, readings: [[moment,
level]], events: [{kind, start, minutes, change, word}]}, breath: {awake, low,
high}, oxygen: {average, low, latest}, sleep: a night as below, or null}

"trends": {units, days: [{date, steps, goal, meters, floors, active, total
(calories), resting, heart_low, heart_high, stress, battery_high, battery_low,
moderate, vigorous, intensity_goal, breath, oxygen}], nights: [{date, seconds,
score, word, deep, light, rem, awake (seconds of each), start, end, heart,
breath, oxygen, stress, need (minutes), naps (seconds)}], hrv: [{date, night,
week, high, status, low, balanced_low, balanced_high}], weight: [{date,
kilograms, fat}], vo2: [{date, value}], age: {actual, fitness, achievable}},
each list oldest first.

"activities": {units, activities: [{id, name, kind, start, seconds, moving,
meters, climb, speed (meters a second), heart, heart_high, calories, steps,
cadence, power, aerobic, anaerobic, effect, load, place, battery, moderate,
vigorous, vo2, record}]}, newest first.
"""

import asyncio
import base64
import contextlib
import hashlib
import json
import math
import os
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx

from desk_display.providers.web import refresh_now
from desk_display.sources import FetchContext, Provider, Source, SourceError

HOST = "https://personal.connectapi.garmin.com"
HOST_CHINA = "https://personal.connectapi.garmin.cn"
TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
TIMEOUT_SECONDS = 30
# How many times one request is tried when Garmin's servers are busy, and the
# wait between.
TRIES = 2
TRY_AGAIN_SECONDS = 2
# After Garmin's sign-in fails to give a token it is left alone this long:
# asking it again and again is what makes it stop answering.
TOKEN_REST_SECONDS = 300
# A token this near its end is exchanged for a new one, as Garmin's own client does.
TOKEN_SPARE_SECONDS = 3600
# How many requests are in the air at once, so a year of trends is not one burst.
AT_ONCE = 3
# The longest stretch each address answers for in one request, from Garmin's
# reference; a longer one is asked for in pieces (three months of nights in
# one request is refused). The reference names no limit for heart rate
# variability or VO2 max; each answered a year at once on 9 December 2026.
SUMMARY_DAYS = 364
SLEEP_DAYS = 31
WEIGHT_DAYS = 364
UNSTATED_DAYS = 364
# How far back the trends go. Each month of nights is a request, so they stop
# at three.
TREND_DAYS = 364
NIGHT_DAYS = 93
HRV_DAYS = 364
VO2_DAYS = 364
# How finely a day of Body Battery is asked for: with none Garmin gives only
# the turning points, with this many pieces a reading every few minutes.
BATTERY_PIECES = 288
MAX_ACTIVITIES = 40
MAX_READINGS = 1500
MAX_EVENTS = 30
MAX_TEXT = 120
# The account's units are asked for once in this long.
UNITS_SECONDS = 24 * 3600

# Where the token is kept across restarts: one file, overwritten, which only
# this user may read. It names its key by a digest, never by the key.
TOKEN_FILE = Path(__file__).resolve().parents[2] / ".cache" / "garmin-token.json"
MAX_TOKEN_BYTES = 20_000

# The token for each key, by a digest of the key: (token, when it ends).
tokens: dict[str, tuple[str, float]] = {}
token_lock = asyncio.Lock()
# When the sign-in last failed, and what it said: [moment, words].
token_failure: list = [0.0, ""]
# The measurement system of each account: (units, when asked).
units_held: dict[str, tuple[str, float]] = {}
gate = asyncio.Semaphore(AT_ONCE)


class Stopped(SourceError):
    """Garmin cannot be asked at all just now: no key, a key it refuses, too
    many requests, or no way to reach it. Nothing else is worth asking for."""


def host_of(source: Source) -> str:
    return HOST_CHINA if source.options.get("china") else HOST


def key_of(context: FetchContext) -> str:
    key = str(context.variables.get("garmin_api_key") or "").strip()
    if not key:
        raise Stopped("Set garmin_api_key under [variables] in config.local.toml")
    return key


def token_end(token: str) -> float:
    """When a token stops working, read from the token itself."""
    try:
        middle = token.split(".")[1]
        return float(json.loads(base64.urlsafe_b64decode(middle + "=" * (-len(middle) % 4)))["exp"])
    except (IndexError, KeyError, TypeError, ValueError):
        raise SourceError("Garmin did not answer with a token.") from None


def kept_token(slot: str) -> tuple[str, float] | None:
    """The token left by the last run of the server, if it is for this key."""
    try:
        kept = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
        if kept["slot"] == slot:
            return str(kept["token"]), float(kept["ends"])
    except (OSError, KeyError, TypeError, ValueError):
        pass
    return None


def keep_token(slot: str, token: str, ends: float) -> None:
    """Write the token where the next run will find it. Going without is no
    harm: a new one is asked for."""
    if len(token) > MAX_TOKEN_BYTES:
        return
    with contextlib.suppress(OSError):
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        opened = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(opened, "w", encoding="utf-8") as file:
            json.dump({"slot": slot, "token": token, "ends": ends}, file)
        TOKEN_FILE.chmod(0o600)


async def send(context: FetchContext, method: str, address: str, **more: object) -> httpx.Response:
    """One request to Garmin. Its servers now and then answer that they are
    busy (502 to 504) or not at all; that is tried once more after a moment."""
    for attempt in range(TRIES):
        try:
            reply = await context.client.request(method, address, timeout=TIMEOUT_SECONDS, **more)
        except httpx.HTTPError:
            reply = None
        if reply is not None and reply.status_code not in (502, 503, 504):
            return reply
        if attempt < TRIES - 1:
            await asyncio.sleep(TRY_AGAIN_SECONDS)
    if reply is None:
        raise Stopped("Garmin could not be reached.")
    raise Stopped(
        f"Garmin is not answering just now ({reply.status_code}). It will be tried again."
    )


async def token_for(source: Source, context: FetchContext, fresh: bool = False) -> str:
    """The token for the person's key, exchanged for a new one when it is
    near its end. What goes wrong is said without the key."""
    key = key_of(context)
    host = host_of(source)
    slot = hashlib.sha256(f"{host}\0{key}".encode()).hexdigest()
    async with token_lock:
        held = tokens.get(slot) or (None if fresh else kept_token(slot))
        if held and not fresh and held[1] - time.time() > TOKEN_SPARE_SECONDS:
            tokens[slot] = held
            return held[0]
        if time.time() - token_failure[0] < TOKEN_REST_SECONDS:
            raise Stopped(token_failure[1])
        try:
            reply = await send(
                context,
                "POST",
                host + TOKEN_PATH,
                headers={"Accept": "*/*", "Authorization": f"ApiKey {key}"},
            )
        except Stopped as error:
            token_failure[:] = [time.time(), str(error)]
            raise
        if reply.status_code in (401, 403):
            raise Stopped(
                "Garmin did not accept the key. It may have run out: make a new one on "
                "Garmin Connect and put it in config.local.toml as garmin_api_key."
            )
        if reply.status_code != 200:
            raise Stopped(f"Garmin answered {reply.status_code} to the key.")
        token = reply.text.strip()
        tokens.clear()
        tokens[slot] = (token, token_end(token))
        keep_token(slot, *tokens[slot])
        return token


async def ask(source: Source, context: FetchContext, path: str, **params: object) -> object:
    """One answer from Garmin, or None where it has nothing to say."""
    for attempt in (0, 1):
        token = await token_for(source, context, fresh=attempt == 1)
        async with gate:
            reply = await send(
                context,
                "GET",
                host_of(source) + path,
                params=params,
                headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
            )
        # A token can stop working before its end; one new one is tried.
        if reply.status_code == 401 and attempt == 0:
            continue
        break
    if reply.status_code == 429:
        raise Stopped("Garmin says it has been asked too often. It will be tried again.")
    if reply.status_code in (204, 404) or (reply.status_code == 200 and not reply.content):
        return None
    if reply.status_code != 200:
        raise SourceError(f"Garmin answered {reply.status_code}.")
    try:
        return reply.json()
    except ValueError:
        raise SourceError("Garmin's answer could not be read.") from None


async def maybe(asking) -> object:
    """An answer the dashboard can do without: None when Garmin will not give
    it, as for something the person's watch does not measure."""
    try:
        return await asking
    except Stopped:
        raise
    except SourceError:
        return None


def pieces(first: date, last: date, most: int) -> list[tuple[str, str]]:
    """The stretch from first to last, cut into runs of at most `most` days."""
    runs = []
    start = first
    while start <= last:
        end = min(start + timedelta(days=most - 1), last)
        runs.append((start.isoformat(), end.isoformat()))
        start = end + timedelta(days=1)
    return runs


def number(value: object) -> float | int | None:
    """A figure as Garmin gave it, or None for anything that is not one.
    Garmin writes -1 and -2 for "not measured"."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return round(value, 2) if isinstance(value, float) else value


def whole(value: object) -> int | None:
    found = number(value)
    return None if found is None else round(found)


def words(value: object) -> str:
    """One of Garmin's own labels ("BALANCED", "very_stressful") as plain
    words, and nothing for its ways of saying it has none."""
    said = " ".join(str(value or "").replace("_", " ").split()).lower()[:MAX_TEXT]
    return "" if said in ("unknown", "none", "not available") else said


def moment(value: object, local: bool = False) -> int | None:
    """A time as seconds since 1970. Garmin writes times as milliseconds, as
    those milliseconds in a string, or as a date and time with no zone, which
    is GMT unless the field is one of its local ones."""
    if isinstance(value, dict):
        value = value.get("date")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return round(value / 1000) if value > 1e11 else round(value)
    text = str(value or "").strip()
    if not text:
        return None
    if text.lstrip("-").isdigit():
        return moment(int(text))
    try:
        found = datetime.fromisoformat(text.replace(" ", "T"))
    except ValueError:
        return None
    if found.tzinfo is None:
        found = found.astimezone() if local else found.replace(tzinfo=UTC)
    return round(found.timestamp())


def inside(value: object, *path: str) -> object:
    for name in path:
        value = value.get(name) if isinstance(value, dict) else None
    return value


async def units_of(source: Source, context: FetchContext) -> str:
    """The measurement system the account is set to, asked for once a day."""
    host = host_of(source)
    held = units_held.get(host)
    if held and time.time() - held[1] < UNITS_SECONDS:
        return held[0]
    settings = await maybe(ask(source, context, "/userprofile-service/userprofile/settings"))
    system = str(
        inside(settings, "measurementSystem")
        or inside(settings, "userData", "measurementSystem")
        or ""
    )
    units = system if system in ("metric", "statute_us", "statute_uk") else "statute_us"
    if settings is not None:
        units_held[host] = (units, time.time())
    return units


def readings(rows: object, at: int, value: int) -> list[list[int]]:
    """A day's readings as [moment, value], leaving out the moments with none."""
    found = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, list) or len(row) <= max(at, value):
            continue
        when, figure = moment(row[at]), whole(row[value])
        if when is not None and figure is not None:
            found.append([when, figure])
    found.sort()
    # Asked for in pieces, Garmin gives the lowest and the highest of each,
    # which are most often one reading twice.
    found = [row for at_row, row in enumerate(found) if at_row == 0 or row != found[at_row - 1]]
    # Evenly thinned if a watch ever sends more than a chart can use.
    step = -(-len(found) // MAX_READINGS) if found else 1
    return found[::step]


def column(
    descriptors: object, key_field: str, index_field: str, wanted: str, otherwise: int
) -> int:
    """Which column of a day's readings holds what, as Garmin describes it."""
    for one in descriptors if isinstance(descriptors, list) else []:
        if isinstance(one, dict) and str(one.get(key_field, "")).lower() == wanted.lower():
            return whole(one.get(index_field)) or 0
    return otherwise


def night_of(sleep: object) -> dict | None:
    """One night, from either of the shapes Garmin gives a night in."""
    if isinstance(sleep, dict) and isinstance(sleep.get("dailySleepDTO"), dict):
        sleep = sleep["dailySleepDTO"]
    if not isinstance(sleep, dict) or not number(sleep.get("sleepTimeSeconds")):
        return None
    return {
        "date": str(sleep.get("calendarDate") or "")[:10],
        "seconds": whole(sleep.get("sleepTimeSeconds")),
        "score": whole(inside(sleep, "sleepScores", "overall", "value")),
        "word": words(inside(sleep, "sleepScores", "overall", "qualifierKey")),
        "deep": whole(sleep.get("deepSleepSeconds")),
        "light": whole(sleep.get("lightSleepSeconds")),
        "rem": whole(sleep.get("remSleepSeconds")),
        "awake": whole(sleep.get("awakeSleepSeconds")),
        "start": moment(sleep.get("sleepStartTimestampGMT")),
        "end": moment(sleep.get("sleepEndTimestampGMT")),
        "heart": whole(sleep.get("avgHeartRate")),
        "breath": number(sleep.get("averageRespirationValue")),
        "oxygen": number(sleep.get("averageSpO2Value")),
        "stress": whole(sleep.get("avgSleepStress")),
        "need": whole(inside(sleep, "sleepNeed", "actual")),
        "naps": whole(sleep.get("napTimeSeconds")),
    }


def battery_events(events: object) -> list[dict]:
    found = []
    for event in events if isinstance(events, list) else []:
        if not isinstance(event, dict):
            continue
        length = (
            number(event.get("durationInMilliseconds"))
            or number(event.get("durationInMillis"))
            or 0
        )
        found.append(
            {
                "kind": words(event.get("eventType")),
                "start": moment(event.get("eventStartTimeGmt")),
                "minutes": round(length / 60000),
                "change": event.get("bodyBatteryImpact")
                if isinstance(event.get("bodyBatteryImpact"), int)
                else None,
                "word": words(event.get("shortFeedback") or event.get("feedbackType")),
            }
        )
    return found[:MAX_EVENTS]


async def fetch_today(source: Source, context: FetchContext) -> dict:
    today = date.today().isoformat()
    day, heart, battery, sleep, units = await asyncio.gather(
        ask(source, context, "/usersummary-service/usersummary/daily", calendarDate=today),
        maybe(ask(source, context, "/wellness-service/wellness/dailyHeartRate", date=today)),
        maybe(
            ask(
                source,
                context,
                "/wellness-service/wellness/bodyBattery/reports/daily",
                startDate=today,
                endDate=today,
                chunks=BATTERY_PIECES,
            )
        ),
        maybe(ask(source, context, "/sleep-service/sleep/dailySleep", date=today)),
        units_of(source, context),
    )
    day = day if isinstance(day, dict) else {}
    heart = heart if isinstance(heart, dict) else {}
    report = (
        battery[0] if isinstance(battery, list) and battery and isinstance(battery[0], dict) else {}
    )
    levels = readings(
        report.get("bodyBatteryValuesArray"),
        column(
            report.get("bodyBatteryValueDescriptorDTOList"),
            "bodyBatteryValueDescriptorKey",
            "bodyBatteryValueDescriptorIndex",
            "timestamp",
            0,
        ),
        column(
            report.get("bodyBatteryValueDescriptorDTOList"),
            "bodyBatteryValueDescriptorKey",
            "bodyBatteryValueDescriptorIndex",
            "bodyBatteryLevel",
            2,
        ),
    )
    beats = readings(
        heart.get("heartRateValues"),
        column(heart.get("heartRateValueDescriptors"), "key", "index", "timestamp", 0),
        column(heart.get("heartRateValueDescriptors"), "key", "index", "heartrate", 1),
    )
    return {
        "date": today,
        "units": units,
        "synced": moment(day.get("lastSyncTimestampGMT")),
        "steps": {
            "value": whole(day.get("totalSteps")),
            "goal": whole(day.get("dailyStepGoal")),
            "meters": whole(day.get("totalDistanceMeters")),
        },
        "floors": {
            "value": whole(day.get("floorsAscended")),
            "goal": whole(day.get("userFloorsAscendedGoal")),
        },
        "calories": {
            "total": whole(day.get("totalKilocalories")),
            "active": whole(day.get("activeKilocalories")),
            "resting": whole(day.get("bmrKilocalories")),
        },
        "intensity": {
            "moderate": whole(day.get("moderateIntensityMinutes")),
            "vigorous": whole(day.get("vigorousIntensityMinutes")),
            "goal": whole(day.get("intensityMinutesGoal")),
        },
        "heart": {
            "resting": whole(day.get("restingHeartRate")) or whole(heart.get("restingHeartRate")),
            "week_resting": whole(day.get("lastSevenDaysAvgRestingHeartRate")),
            "low": whole(day.get("minHeartRate")),
            "high": whole(day.get("maxHeartRate")),
            "readings": beats,
        },
        "stress": {
            "average": whole(day.get("averageStressLevel")),
            "highest": whole(day.get("maxStressLevel")),
            "word": words(day.get("stressQualifier")),
            "rest": whole(day.get("restStressDuration")),
            "low": whole(day.get("lowStressDuration")),
            "medium": whole(day.get("mediumStressDuration")),
            "high": whole(day.get("highStressDuration")),
        },
        "battery": {
            "now": whole(day.get("bodyBatteryMostRecentValue"))
            or (levels[-1][1] if levels else None),
            "high": whole(day.get("bodyBatteryHighestValue")),
            "low": whole(day.get("bodyBatteryLowestValue")),
            "charged": whole(day.get("bodyBatteryChargedValue")) or whole(report.get("charged")),
            "drained": whole(day.get("bodyBatteryDrainedValue")) or whole(report.get("drained")),
            "at_wake": whole(day.get("bodyBatteryAtWakeTime")),
            "readings": levels,
            "events": battery_events(
                day.get("bodyBatteryActivityEventList") or report.get("bodyBatteryActivityEvent")
            ),
        },
        "breath": {
            "awake": number(day.get("avgWakingRespirationValue")),
            "low": number(day.get("lowestRespirationValue")),
            "high": number(day.get("highestRespirationValue")),
        },
        "oxygen": {
            "average": number(day.get("averageSpo2")),
            "low": whole(day.get("lowestSpo2")),
            "latest": whole(day.get("latestSpo2")),
        },
        "sleep": night_of(sleep),
    }


def day_of(day: dict) -> dict:
    """One day of the year's summaries, in the few numbers a trend needs."""
    return {
        "date": str(day.get("calendarDate") or "")[:10],
        "steps": whole(inside(day, "movement", "steps", "value")),
        "goal": whole(inside(day, "movement", "steps", "goal")),
        "meters": whole(inside(day, "movement", "steps", "distanceInMeters")),
        "floors": whole(inside(day, "movement", "floorsAscended", "value")),
        "active": whole(inside(day, "calories", "burnedActive")),
        "total": whole(inside(day, "calories", "burnedTotal")),
        "resting": whole(inside(day, "heartRate", "restingValue")),
        "heart_low": whole(inside(day, "heartRate", "minValue")),
        "heart_high": whole(inside(day, "heartRate", "maxValue")),
        "stress": whole(inside(day, "stress", "avgLevel")),
        "battery_high": whole(inside(day, "bodyBattery", "maxValue")),
        "battery_low": whole(inside(day, "bodyBattery", "minValue")),
        "moderate": whole(inside(day, "intensityMinutes", "moderate")),
        "vigorous": whole(inside(day, "intensityMinutes", "vigorous")),
        "intensity_goal": whole(inside(day, "intensityMinutes", "goal")),
        "breath": whole(inside(day, "respiration", "avgValue")),
        "oxygen": whole(inside(day, "pulseOx", "avgValue")),
    }


async def joined(source: Source, context: FetchContext, runs: list, asking, listed) -> list:
    """What several stretches answer, as one list. A stretch Garmin will not
    give is left out."""
    answers = await asyncio.gather(*(maybe(asking(start, end)) for start, end in runs))
    found = []
    for answer in answers:
        rows = listed(answer)
        if isinstance(rows, list):
            found.extend(row for row in rows if isinstance(row, dict))
    return found


async def fetch_trends(source: Source, context: FetchContext) -> dict:
    today = date.today()

    def back(days: int) -> date:
        return today - timedelta(days=days - 1)

    summaries, nights, hrv, weight, vo2, age, units = await asyncio.gather(
        joined(
            source,
            context,
            pieces(back(TREND_DAYS), today, SUMMARY_DAYS),
            lambda start, end: ask(
                source,
                context,
                "/usersummary-service/v2/dailysummaries",
                startDate=start,
                endDate=end,
            ),
            lambda answer: inside(answer, "data"),
        ),
        joined(
            source,
            context,
            pieces(back(NIGHT_DAYS), today, SLEEP_DAYS),
            lambda start, end: ask(
                source,
                context,
                "/sleep-service/sleep/dailySleepSummariesByDate",
                startDate=start,
                endDate=end,
            ),
            lambda answer: answer,
        ),
        joined(
            source,
            context,
            pieces(back(HRV_DAYS), today, UNSTATED_DAYS),
            lambda start, end: ask(source, context, f"/hrv-service/hrv/daily/{start}/{end}"),
            lambda answer: inside(answer, "hrvSummaries"),
        ),
        maybe(
            ask(
                source,
                context,
                f"/weight-service/weight/range/{back(WEIGHT_DAYS).isoformat()}/{today.isoformat()}",
                includeAll="false",
            )
        ),
        joined(
            source,
            context,
            pieces(back(VO2_DAYS), today, UNSTATED_DAYS),
            lambda start, end: ask(
                source, context, f"/metrics-service/metrics/maxmet/daily/{start}/{end}"
            ),
            lambda answer: answer,
        ),
        maybe(ask(source, context, f"/fitnessage-service/fitnessage/v2/{today.isoformat()}")),
        units_of(source, context),
    )
    days = sorted((day_of(day) for day in summaries), key=lambda day: day["date"])
    slept = sorted(
        filter(None, (night_of(night) for night in nights)), key=lambda night: night["date"]
    )
    varied = sorted(
        (
            {
                "date": str(one.get("calendarDate") or "")[:10],
                "night": whole(one.get("lastNightAvg")),
                "week": whole(one.get("weeklyAvg")),
                "high": whole(one.get("lastNight5MinHigh")),
                "status": words(one.get("status")),
                "low": whole(inside(one, "baseline", "lowUpper")),
                "balanced_low": whole(inside(one, "baseline", "balancedLow")),
                "balanced_high": whole(inside(one, "baseline", "balancedUpper")),
            }
            for one in hrv
        ),
        key=lambda one: one["date"],
    )
    weighed = []
    for one in inside(weight, "dailyWeightSummaries") or []:
        latest = inside(one, "latestWeight")
        grams = number(inside(latest, "weight"))
        if grams is None:
            continue
        weighed.append(
            {
                "date": str(one.get("summaryDate") or "")[:10],
                # Garmin's own site gives weights in grams; the reference says kilograms.
                "kilograms": round(grams / 1000, 2) if grams > 1000 else grams,
                "fat": number(inside(latest, "bodyFat")),
            }
        )
    weighed.sort(key=lambda one: one["date"])
    fitness = []
    for one in vo2:
        part = inside(one, "generic") or inside(one, "cycling") or {}
        value = number(part.get("vo2MaxPreciseValue")) or number(part.get("vo2MaxValue"))
        if value is not None:
            fitness.append({"date": str(part.get("calendarDate") or "")[:10], "value": value})
    fitness.sort(key=lambda one: one["date"])
    age = age[0] if isinstance(age, list) and age else age
    return {
        "units": units,
        "days": [day for day in days if day["date"]],
        "nights": slept,
        "hrv": [one for one in varied if one["date"] and one["night"] is not None],
        "weight": weighed,
        "vo2": fitness,
        "age": {
            "actual": whole(inside(age, "chronologicalAge")),
            "fitness": number(inside(age, "fitnessAge")),
            "achievable": number(inside(age, "achievableFitnessAge")),
        },
    }


async def fetch_activities(source: Source, context: FetchContext) -> dict:
    found, units = await asyncio.gather(
        ask(
            source,
            context,
            "/activitylist-service/activities/search/activities",
            start=0,
            limit=MAX_ACTIVITIES,
        ),
        units_of(source, context),
    )
    activities = []
    for one in found if isinstance(found, list) else []:
        if not isinstance(one, dict):
            continue
        activities.append(
            {
                "id": str(one.get("activityId") or ""),
                "name": " ".join(str(one.get("activityName") or "").split())[:MAX_TEXT],
                "kind": str(inside(one, "activityType", "typeKey") or "")[:60],
                "start": moment(one.get("startTimeGMT"))
                or moment(one.get("startTimeLocal"), local=True),
                "seconds": whole(one.get("duration")),
                "moving": whole(one.get("movingDuration")),
                "meters": whole(one.get("distance")),
                "climb": whole(one.get("elevationGain")),
                "speed": number(one.get("averageSpeed")),
                "heart": whole(one.get("averageHR")),
                "heart_high": whole(one.get("maxHR")),
                "calories": whole(one.get("calories")),
                "steps": whole(one.get("steps")),
                "cadence": whole(one.get("averageRunningCadenceInStepsPerMinute")),
                "power": whole(one.get("avgPower")),
                "aerobic": number(one.get("aerobicTrainingEffect")),
                "anaerobic": number(one.get("anaerobicTrainingEffect")),
                "effect": words(one.get("trainingEffectLabel")),
                "load": whole(one.get("activityTrainingLoad")),
                "place": " ".join(str(one.get("locationName") or "").split())[:MAX_TEXT],
                "battery": one.get("differenceBodyBattery")
                if isinstance(one.get("differenceBodyBattery"), int)
                else None,
                "moderate": whole(one.get("moderateIntensityMinutes")),
                "vigorous": whole(one.get("vigorousIntensityMinutes")),
                "vo2": number(one.get("vO2MaxValue")),
                "record": bool(one.get("pr")),
            }
        )
    activities.sort(key=lambda one: one["start"] or 0, reverse=True)
    return {"units": units, "activities": activities}


PARTS = {"today": fetch_today, "trends": fetch_trends, "activities": fetch_activities}


async def fetch_garmin(source: Source, context: FetchContext, key: str) -> object:
    part = PARTS.get(str(source.options.get("part", "today")))
    if part is None:
        raise SourceError('part must be "today", "trends" or "activities"')
    return await part(source, context)


def day_key(source: Source, context: FetchContext, client_values: dict) -> str:
    """The copy held is for one day: at midnight it is dropped."""
    return date.today().isoformat()


GARMIN_PROVIDER = Provider(key=day_key, fetch=fetch_garmin, actions={"refresh": refresh_now})
