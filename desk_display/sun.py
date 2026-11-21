"""When the sun rises and sets, worked out from a latitude and longitude with
no outside service, so that displays can dim themselves at night.

The arithmetic is the standard sunrise equation; it is good to a couple of
minutes, which is plenty for deciding when to dim a screen.
"""

import math
import time

J2000 = 2451545.0
UNIX_EPOCH_JULIAN = 2440587.5
DAY_SECONDS = 86400
# Used when the config gives no location: night is 9 in the evening to 7.
FALLBACK_NIGHT_HOURS = (21, 7)


def sun_times(moment: float, latitude: float, longitude: float) -> tuple[float, float] | None:
    """Sunrise and sunset, in seconds since 1970, for the day `moment` falls in
    at that place. None where the sun does not rise or does not set that day."""
    julian_day = round(moment / DAY_SECONDS + UNIX_EPOCH_JULIAN - J2000 + longitude / 360)
    noon = julian_day - longitude / 360
    anomaly = math.radians((357.5291 + 0.98560028 * noon) % 360)
    centre = (
        1.9148 * math.sin(anomaly) + 0.02 * math.sin(2 * anomaly) + 0.0003 * math.sin(3 * anomaly)
    )
    ecliptic = math.radians((math.degrees(anomaly) + centre + 180 + 102.9372) % 360)
    transit = J2000 + noon + 0.0053 * math.sin(anomaly) - 0.0069 * math.sin(2 * ecliptic)
    declination = math.asin(math.sin(ecliptic) * math.sin(math.radians(23.4397)))
    place = math.radians(latitude)
    cosine = (math.sin(math.radians(-0.833)) - math.sin(place) * math.sin(declination)) / (
        math.cos(place) * math.cos(declination)
    )
    if not -1 <= cosine <= 1:
        return None
    half_day = math.degrees(math.acos(cosine)) / 360

    def as_unix(julian: float) -> float:
        return (julian - UNIX_EPOCH_JULIAN) * DAY_SECONDS

    return as_unix(transit - half_day), as_unix(transit + half_day)


def is_night(variables: dict, moment: float | None = None) -> bool:
    """Whether it is dark where the display is: by the sun if the config's
    [variables] give a latitude and longitude, by the clock if not."""
    moment = time.time() if moment is None else moment
    try:
        times = sun_times(moment, float(variables["latitude"]), float(variables["longitude"]))
    except (KeyError, TypeError, ValueError):
        times = None
    if times is None:
        hour = time.localtime(moment).tm_hour
        evening, morning = FALLBACK_NIGHT_HOURS
        return hour >= evening or hour < morning
    sunrise, sunset = times
    return not sunrise <= moment <= sunset
