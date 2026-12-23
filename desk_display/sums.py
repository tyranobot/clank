"""Questions with one right answer, worked out here at once.

"What's 15 percent of 80", "how many cups in a liter", "how many days until
Christmas", "flip a coin": a sum, a conversion, a count of days or a throw of
the dice, done from the words alone (reflexes.py) with no model asked. A
question that is anything more than one of these gives None, and goes to
Clank. Nothing here is ever run as code: the words are read into numbers and
the four rules of arithmetic, and that is all it knows.
"""

import math
import random
import re
from datetime import date, datetime, timedelta

UNITS = {
    word: value
    for value, word in enumerate(
        [
            "zero",
            "one",
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
            "eleven",
            "twelve",
            "thirteen",
            "fourteen",
            "fifteen",
            "sixteen",
            "seventeen",
            "eighteen",
            "nineteen",
        ]
    )
}
TENS = {
    word: 10 * value
    for value, word in enumerate(
        ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"], start=2
    )
}
SCALES = {"hundred": 100, "thousand": 1_000, "million": 1_000_000, "billion": 1_000_000_000}
PARTS = {"half": 2, "halves": 2, "third": 3, "thirds": 3, "quarter": 4, "quarters": 4}
PARTS |= {"fourth": 4, "fourths": 4, "eighth": 8, "eighths": 8}
# Beyond this a sum is not one that somebody says aloud.
LARGEST = 1e15

OPERATORS = [
    (r"(?<=\d) ?x ?(?=\d)|×|\*", "*"),
    (r"multiplied by|times", "*"),
    (r"divided by|÷|/|over", "/"),
    (r"to the power of|\^", "^"),
    (r"plus|\+", "+"),
    (r"minus|(?<=[\w)]) ?[-–](?= ?\d)", "-"),
]

# What each unit is worth in the first of its kind, by every name it goes by.
KINDS: dict[str, list[tuple[float, str]]] = {
    "length": [
        (1, "meter meters metre metres m"),
        (1000, "kilometer kilometers kilometre kilometres km kms"),
        (0.01, "centimeter centimeters centimetre centimetres cm"),
        (0.001, "millimeter millimeters mm"),
        (1609.344, "mile miles mi"),
        (0.9144, "yard yards"),
        (0.3048, "foot feet ft"),
        (0.0254, "inch inches"),
        (1852, "nautical-mile nautical-miles"),
    ],
    "weight": [
        (1, "gram grams g"),
        (1000, "kilogram kilograms kilo kilos kg"),
        (0.001, "milligram milligrams mg"),
        (453.59237, "pound pounds lb lbs"),
        (28.349523125, "ounce ounces oz"),
        (6350.29318, "stone"),
        (907184.74, "ton tons"),
        (1_000_000, "tonne tonnes metric-ton metric-tons"),
    ],
    "volume": [
        (1, "milliliter milliliters millilitre millilitres ml"),
        (1000, "liter liters litre litres"),
        (236.5882365, "cup cups"),
        (14.78676478125, "tablespoon tablespoons tbsp"),
        (4.92892159375, "teaspoon teaspoons tsp"),
        (29.5735295625, "fluid-ounce fluid-ounces"),
        (473.176473, "pint pints"),
        (946.352946, "quart quarts"),
        (3785.411784, "gallon gallons"),
    ],
    "time": [
        (1, "second seconds"),
        (60, "minute minutes"),
        (3600, "hour hours"),
        (86400, "day days"),
        (604800, "week weeks"),
    ],
    "speed": [
        (1, "mph miles-per-hour"),
        (0.621371192, "kph kmh km/h kilometers-per-hour"),
        (1.150779448, "knot knots"),
        (2.236936292, "meters-per-second"),
    ],
    "area": [
        (1, "square-foot square-feet"),
        (10.7639104, "square-meter square-meters"),
        (43560, "acre acres"),
        (107639.104, "hectare hectares"),
        (27878400, "square-mile square-miles"),
    ],
    "heat": [(1, "fahrenheit f"), (2, "celsius centigrade c")],
}
UNIT = {
    name: (kind, worth, names.split()[1 if len(names.split()) > 1 else 0])
    for kind, units in KINDS.items()
    for worth, names in units
    for name in names.split()
}
# Said as it is, whatever name it was asked by.
SAID = {
    "f": "degrees Fahrenheit", "c": "degrees Celsius", "centigrade": "degrees Celsius",
    "miles-per-hour": "miles an hour", "kmh": "kilometers an hour",
    "meters-per-second": "meters a second", "knots": "knots", "stone": "stone",
}  # fmt: skip

MONTHS = {
    name: number
    for number, name in enumerate(
        [
            "january",
            "february",
            "march",
            "april",
            "may",
            "june",
            "july",
            "august",
            "september",
            "october",
            "november",
            "december",
        ],
        start=1,
    )
}
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
HOLIDAYS = {
    "christmas": (12, 25), "christmas day": (12, 25), "christmas eve": (12, 24),
    "new year": (1, 1), "new years": (1, 1), "new years day": (1, 1), "new years eve": (12, 31),
    "halloween": (10, 31), "valentines day": (2, 14), "valentines": (2, 14),
    "independence day": (7, 4), "fourth of july": (7, 4), "4th of july": (7, 4),
    "saint patricks day": (3, 17), "st patricks day": (3, 17),
}  # fmt: skip


def tidy(words: str) -> str:
    """The words in lower case, with the marks that matter in a sum kept."""
    words = words.lower().replace("’", "'").replace("'s ", " is ")
    words = re.sub(r"(?<=\d),(?=\d{3})", "", words)
    words = re.sub(r"[?!,;$'\"]|\.(?!\d)", " ", words)
    words = re.sub(r"(?<=\d) ?%", " percent", words)
    words = re.sub(r"(?<=[a-z])-(?=[a-z])", " ", words)
    return " ".join(words.replace("per cent", "percent").replace("°", " degrees ").split())


def number(words: str) -> float | None:
    """A number however it is said: "12.5", "two hundred and fifty", "three
    quarters", "one and a half", "half a", "2 1/2"."""
    words = words.strip()
    if re.fullmatch(r"-?\d*\.?\d+", words):
        return float(words)
    if words in ("a", "an", "one"):
        return 1.0
    words = re.sub(r"(?<=\w)(?: of)?(?: an?)?$", "", words)
    if found := re.fullmatch(r"(.+?) and (?:a |one )?(half|quarter|third)", words):
        whole = number(found[1])
        return None if whole is None else whole + 1 / PARTS[found[2]]
    if found := re.fullmatch(r"(?:(\d+) )?(\d+)/(\d+)", words):
        return int(found[1] or 0) + int(found[2]) / int(found[3]) if int(found[3]) else None
    if (found := re.fullmatch(r"(?:(\w+) )?(\w+)", words)) and found[2] in PARTS:
        count = number(found[1]) if found[1] else 1.0
        return None if count is None else count / PARTS[found[2]]
    if " point " in words:
        whole, _, rest = words.partition(" point ")
        digits = [UNITS.get(word, 10) for word in rest.split()]
        start = number(whole)
        if start is None or not digits or max(digits) > 9:
            return None
        return start + float("0." + "".join(map(str, digits)))
    total, part, last = 0.0, 0.0, ""
    for word in words.split():
        if word == "and" and last in SCALES:
            continue
        if re.fullmatch(r"\d+(\.\d+)?", word) and not last:
            part = float(word)
        elif word in UNITS and (not last or last in TENS or last in SCALES):
            if last in TENS and not 0 < UNITS[word] < 10:
                return None
            part += UNITS[word]
        elif word in TENS and (not last or last in SCALES):
            part += TENS[word]
        elif word == "a" and not last:
            part = 1
        elif word == "hundred" and 0 < part < 100:
            part *= 100
        elif word in SCALES and word != "hundred" and part:
            total, part = total + part * SCALES[word], 0.0
        else:
            return None
        last = word
    return total + part if last else None


def said(value: float) -> str:
    """A number as it is written: to two places, or three figures if small."""
    if value and abs(value) < 0.1:
        return f"{value:.3g}" if abs(value) >= 1e-4 else f"{value:.2e}"
    text = f"{value:,.2f}"
    return text.rstrip("0").rstrip(".")


def rounded(value: float) -> bool:
    return abs(value - round(value, 2)) > 1e-9


def reckon(words: str) -> float | None:
    """A sum in words or signs: numbers joined by the four rules and powers,
    with the usual order among them."""
    words = re.sub(r"\bsquared\b", " ^ 2", re.sub(r"\bcubed\b", " ^ 3", words))
    if found := re.fullmatch(r"(?:the )?square root of (.+)", words):
        inside = number(found[1])
        return math.sqrt(inside) if inside is not None and inside >= 0 else None
    # "3/4" said of a sum is the same either way.
    for pattern, sign in OPERATORS:
        letters = pattern[0].isalpha()
        words = re.sub(rf"\b(?:{pattern})(?!\w)" if letters else pattern, f" {sign} ", words)
    pieces = [piece.strip() for piece in re.split(r" ([*/^+\-]) ", f" {words} ")]
    if len(pieces) < 3 or len(pieces) > 21:
        return None
    values = [number(piece) for piece in pieces[::2]]
    signs = pieces[1::2]
    if any(value is None for value in values):
        return None
    try:
        for level in ("^", "*/", "+-"):
            index = 0
            while index < len(signs):
                if signs[index] not in level:
                    index += 1
                    continue
                left, right = values[index], values.pop(index + 1)
                sign = signs.pop(index)
                if sign == "^" and (abs(right) > 100 or abs(left) > 1e6):
                    return None
                values[index] = {
                    "^": lambda a, b: a**b, "*": lambda a, b: a * b, "/": lambda a, b: a / b,
                    "+": lambda a, b: a + b, "-": lambda a, b: a - b,
                }[sign](left, right)  # fmt: skip
    except (ZeroDivisionError, OverflowError):
        return None
    result = values[0]
    return result if isinstance(result, float) and abs(result) < LARGEST else None


def convert(count: float, given: str, wanted: str) -> str | None:
    """So many of one unit in another, where both measure the same thing."""
    # An ounce of anything measured in cups is a fluid one.
    for one, other in ((given, wanted), (wanted, given)):
        if one in ("ounce", "ounces", "oz") and UNIT.get(other, ("",))[0] == "volume":
            given = "fluid-ounces" if one == given else given
            wanted = "fluid-ounces" if one == wanted else wanted
    if given not in UNIT or wanted not in UNIT:
        return None
    kind, worth, name = UNIT[given]
    other_kind, other_worth, other_name = UNIT[wanted]
    if kind != other_kind or name == other_name:
        return None
    if kind == "heat":
        value = (count - 32) / 1.8 if name == "f" else count * 1.8 + 32
        value = float(round(value))
    else:
        value = count * worth / other_worth
    # As exact as anyone measures: 355 milliliters, 4.23 cups.
    near = round(value, 0 if abs(value) >= 100 else 1 if abs(value) >= 10 else 2) or value
    about = "about " if abs(value - near) > 1e-9 else ""
    value = near
    single = KINDS[kind] and next(names.split()[0] for w, names in KINDS[kind] if w == worth)
    left = SAID.get(name, (single if count == 1 else name).replace("-", " "))
    one = next(names.split()[0] for w, names in KINDS[kind] if w == other_worth)
    right = SAID.get(other_name, (one if value == 1 else other_name).replace("-", " "))
    return f"{said(count)} {left} is {about}{said(value)} {right}."


def joined(words: str) -> str:
    """Units of two words made into one."""
    words = re.sub(r"\b(square|nautical|metric|fluid) (?=\w)", r"\1-", words)
    words = re.sub(r"\b(miles|kilometers|meters) (?:per|an|a) (hour|second)\b", r"\1-per-\2", words)
    return re.sub(r"\bdegrees? (?=f|c)", "", words)


def conversion(words: str) -> str | None:
    words = joined(words)
    name = r"([a-z/-]+)"
    if found := re.fullmatch(
        rf"how many {name} (?:are |is )?(?:there )?(?:in|is|are) (.+?) {name}", words
    ):
        count = number(found[2])
        return None if count is None else convert(count, found[3], found[1])
    if found := re.fullmatch(rf"(?:convert )?(.+?) ?{name} (?:in|to|into) {name}", words):
        count = number(found[1])
        return None if count is None else convert(count, found[2], found[3])
    return None


def the_day(words: str, today: date) -> date | None:
    """The next day that goes by this name: a holiday, a date or a weekday."""
    words = re.sub(r"^(?:next |this |the )", "", words)
    words = words.replace("new year is", "new years").replace(" is day", "s day")
    words = words.replace("valentine is", "valentines").replace("patrick is", "patricks")
    if words == "thanksgiving":
        for year in (today.year, today.year + 1):
            first = date(year, 11, 1)
            day = first + timedelta(days=(3 - first.weekday()) % 7 + 21)
            if day >= today:
                return day
    if words in WEEKDAYS:
        return today + timedelta(days=(WEEKDAYS.index(words) - today.weekday()) % 7 or 7)
    when = HOLIDAYS.get(words)
    if when is None:
        found = re.fullmatch(r"([a-z]+) (?:the )?(\d+)(?:st|nd|rd|th)?", words)
        swapped = re.fullmatch(r"(\d+)(?:st|nd|rd|th)? (?:of )?([a-z]+)", words)
        month, day = found.groups() if found else swapped.groups()[::-1] if swapped else ("", "0")
        if month not in MONTHS:
            return None
        when = (MONTHS[month], int(day))
    for year in range(today.year, today.year + 9):
        try:
            day = date(year, *when)
        except ValueError:
            continue
        if day >= today:
            return day
    return None


def days(words: str, now: datetime) -> str | None:
    today = now.date()
    if found := re.fullmatch(
        r"how (many days|many weeks|long)(?: is it| are there)?(?: left)? (?:until|till|til|before|to) (.+)",
        words,
    ):
        day = the_day(found[2], today)
        if day is None:
            return None
        left = (day - today).days
        when = f"{day:%A}, {day:%B} {day.day}"
        if left == 0:
            return "That's today."
        if left == 1:
            return f"One day. It's tomorrow, {when}."
        weeks, over = divmod(left, 7)
        if "weeks" in found[1] and weeks:
            rest = f" and {over} day{'' if over == 1 else 's'}" if over else ""
            return f"{weeks} week{'' if weeks == 1 else 's'}{rest}, to {when}."
        return f"{left} days, to {when}."
    if found := re.fullmatch(
        r"what day (?:of the week )?(?:is|does) (.+?)(?: fall on| on| this year)?", words
    ):
        day = the_day(found[1], today)
        if day is None or found[1] in WEEKDAYS:
            return None
        year = "" if day.year == today.year else f", {day.year}"
        return f"{day:%B} {day.day}{year} is a {day:%A}."
    return None


def chance(words: str) -> str | None:
    if re.fullmatch(r"(?:flip|toss) (?:a|the) coin|heads or tails|coin (?:flip|toss)", words):
        return random.choice(("Heads.", "Tails."))
    if found := re.fullmatch(r"(?:roll|throw) (?:(.+?) )?(?:die|dice|d ?(\d+)s?)", words):
        count, sides = number(found[1] or "one"), int(found[2] or 6)
        if found[1] in ("the", "some"):
            count = 2
        if count is None or count != int(count) or not 1 <= count <= 10 or not 2 <= sides <= 1000:
            return None
        rolls = [random.randint(1, sides) for _ in range(int(count))]
        if len(rolls) == 1:
            return f"{rolls[0]}."
        return f"{', '.join(map(str, rolls[:-1]))} and {rolls[-1]}. That's {sum(rolls)}."
    if found := re.fullmatch(
        r"(?:pick|choose|give me|generate) (?:a |any )?(?:random )?number (?:between|from) (.+?) (?:and|to) (.+)",
        words,
    ):
        low, high = number(found[1]), number(found[2])
        if low is None or high is None or low != int(low) or high != int(high) or low >= high:
            return None
        return f"{random.randint(int(low), int(high))}."
    return None


def share(words: str) -> str | None:
    """Percentages, tips and a bill split between people."""
    if found := re.fullmatch(r"(?:a )?(.+?) percent of (.+)", words):
        part, whole = number(found[1]), number(found[2])
        if part is not None and whole is not None:
            return f"{said(part)}% of {said(whole)} is {said(part * whole / 100)}."
    if found := re.fullmatch(r"(?:a )?(.+?) percent off(?: of)? (.+?)(?: dollars?)?", words):
        part, whole = number(found[1]), number(found[2])
        if part is not None and whole is not None:
            return f"${whole * (1 - part / 100):,.2f}, which saves ${whole * part / 100:,.2f}."
    if found := re.fullmatch(
        r"(?:a |the )?(.+?) percent tip (?:on|for) (?:a )?(.+?)(?: dollars?)?(?: bill)?", words
    ):
        part, whole = number(found[1]), number(found[2])
        if part is not None and whole is not None:
            if whole >= 1000 and whole == int(whole):
                # "Forty-five fifty" is heard as 4550: for Clank to make sense of.
                return None
            tip = whole * part / 100
            return f"The tip is ${tip:,.2f}, for ${whole + tip:,.2f} in all."
    if found := re.fullmatch(
        r"(?:split )?(.+?)(?: dollars)? (?:split )?(?:between|by|among) (.+?)(?: people| ways)?",
        words,
    ):
        whole, people = number(found[1]), number(found[2])
        if whole is not None and people and people == int(people):
            return f"${whole / people:,.2f} each."
    return None


def answer(heard: str, now: datetime) -> str | None:
    """The answer, if this is a question that has one here and nothing more."""
    words = tidy(heard)
    if not words or len(words) > 90:
        return None
    if found := chance(words) or days(words, now) or conversion(words):
        return found
    asked = re.sub(r"^(?:what is|what are|how much is|calculate|work out|and)\s+", "", words)
    if found := share(asked) or conversion(asked):
        return found
    result = reckon(asked)
    if result is None:
        return None
    return f"That's {'about ' if rounded(result) else ''}{said(result)}."
