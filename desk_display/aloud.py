"""Written figures put into words, so that his voice says them whole.

A speech engine reads "ten" better than "10", and "$22.50", "44°F" or "12/25"
worse still: the one in use dropped the cents from every price and half of
some temperatures. What he writes is shown as it is; only what is sent to be
spoken passes through here. A bare whole number below ten thousand is left
alone, since those are read well and may be a year or a flight.
"""

import re

ONES = [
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
TENS = ["_", "_", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
SCALES = [(10**12, "trillion"), (10**9, "billion"), (10**6, "million"), (1000, "thousand")]
MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]
ENDINGS = {"one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth",
           "nine": "ninth", "twelve": "twelfth"}  # fmt: skip
CURRENCY = {
    "$": ("dollar", "cent"), "€": ("euro", "cent"), "£": ("pound", "penny"), "¥": ("yen", ""),
}  # fmt: skip
UNITS = {
    "mph": "miles an hour", "km/h": "kilometers an hour", "kph": "kilometers an hour",
    "km": "kilometers", "cm": "centimeters", "mm": "millimeters", "ft": "feet", "mi": "miles",
    "kg": "kilograms", "lb": "pounds", "lbs": "pounds", "oz": "ounces", "ml": "milliliters",
    "mL": "milliliters", "sq ft": "square feet", "GB": "gigabytes", "MB": "megabytes",
    "TB": "terabytes", "kHz": "kilohertz", "MHz": "megahertz", "bpm": "beats a minute",
}  # fmt: skip
COMPASS = {"NW": "northwest", "NE": "northeast", "SW": "southwest", "SE": "southeast"}

FIGURE = r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?"
MONEY = re.compile(rf"([$€£¥])({FIGURE})(?:\s?(thousand|million|billion|trillion|[KMBT])\b)?")
DATE = re.compile(r"(?<![\d/.-])(1[0-2]|0?[1-9])/(3[01]|[12]\d|0?[1-9])(?:/(\d{4}))?(?![\d/])")
ISO_DATE = re.compile(r"\b(\d{4})-(\d\d)-(\d\d)\b")
CLOCK = re.compile(r"\b(\d{1,2}):([0-5]\d)(?!:)(?:\s?([AaPp])(?:\.[Mm]\.|[Mm]\b))?")
HOUR = re.compile(r"\b(\d{1,2})\s?([AaPp])\.?[Mm]\b")
RANGE = re.compile(
    r"(?<![\w.,/-])(\$?[\d,.]*\d(?:\s?[AaPp][Mm]|°|%)?)\s?[-–—]\s?(?=\$?\d{1,3}(?![\d-]))"
)
DEGREES = re.compile(rf"({FIGURE})\s?°\s?([FC])?\b|({FIGURE})\s?°")
MEASURE = re.compile(
    rf"({FIGURE})\s?({'|'.join(sorted(map(re.escape, UNITS), key=len, reverse=True))})(?![\w/])"
)
PART = re.compile(r"(?<![\d/.-])(?:(\d+) )?(1/2|1/3|2/3|1/4|3/4)(?![\d/])")
PARTS = {"1/2": "half", "1/3": "third", "2/3": "two thirds", "1/4": "quarter",
         "3/4": "three quarters"}  # fmt: skip
PHONE = re.compile(r"(?<![\d-])(?:\((\d{3})\) ?|(\d{3})[-. ])(\d{3})[-.](\d{4})(?![\d-])")
FLIGHT = re.compile(r"\b([A-Z]{2}) ?(\d{3,4})\b")
LONG = {"K": "thousand", "M": "million", "B": "billion", "T": "trillion"}


def whole(value: int) -> str:
    """A whole number in words."""
    if value < 20:
        return ONES[value]
    if value < 100:
        return TENS[value // 10] + (f"-{ONES[value % 10]}" if value % 10 else "")
    if value < 1000:
        rest = value % 100
        return f"{ONES[value // 100]} hundred" + (f" {whole(rest)}" if rest else "")
    for size, name in SCALES:
        if value >= size:
            count, rest = divmod(value, size)
            return f"{whole(count)} {name}" + (f" {whole(rest)}" if rest else "")
    raise ValueError(value)


def figure(text: str) -> str:
    """A number as written, in words: "1,250", "4.23"."""
    before, _, after = text.replace(",", "").partition(".")
    if len(before) > 15:
        return text
    said = whole(int(before))
    after = after.rstrip("0")
    return said + (" point " + " ".join(ONES[int(digit)] for digit in after) if after else "")


def which(value: int) -> str:
    """The place in an order: "twenty-fifth"."""
    said = whole(value)
    start, dash, last = said.rpartition("-")
    if last in ENDINGS:
        last = ENDINGS[last]
    else:
        last = last[:-1] + "ieth" if last.endswith("y") else last + "th"
    return start + dash + last


def money(found: re.Match) -> str:
    sign, amount, size = found.groups()
    unit, small = CURRENCY[sign]
    plural = unit if unit == "yen" else unit + "s"
    if size:
        return f"{figure(amount)} {LONG.get(size, size)} {plural}"
    before, _, after = amount.replace(",", "").partition(".")
    if len(before) > 15:
        return amount
    if not small or len(after) > 2:
        return f"{figure(amount)} {plural}"
    units, cents = int(before), int(after.ljust(2, "0") or 0)
    smalls = "pence" if small == "penny" else "cents"
    cents_said = f"{whole(cents)} {small if cents == 1 else smalls}"
    if not units and cents:
        return cents_said
    said = f"{whole(units)} {unit if units == 1 else plural}"
    return f"{said} and {cents_said}" if cents else said


def day(found: re.Match) -> str:
    month, number, year = found.groups()
    # "1/2" and "3/4" are parts of one unless a year makes them a day.
    if not year and int(number) <= 12:
        return found[0]
    return f"{MONTHS[int(month) - 1]} {which(int(number))}" + (f", {year}" if year else "")


def iso_day(found: re.Match) -> str:
    year, month, number = found.groups()
    if not (1 <= int(month) <= 12 and 1 <= int(number) <= 31):
        return found[0]
    return f"{MONTHS[int(month) - 1]} {which(int(number))}, {year}"


def clock(found: re.Match) -> str:
    hour, minute, half = int(found[1]), int(found[2]), found[3]
    if hour > 24:
        return found[0]
    said = whole(hour)
    if minute:
        said += f" oh {whole(minute)}" if minute < 10 else f" {whole(minute)}"
    elif not half:
        said += " o'clock" if 0 < hour < 13 else " hundred"
    return said + (f" {half.upper()}M" if half else "")


def degrees(found: re.Match) -> str:
    scale = {"F": " Fahrenheit", "C": " Celsius"}.get(found[2] or "", "")
    return f"{figure(found[1] or found[3])} degrees{scale}"


def part(found: re.Match) -> str:
    """ "1/2" is one half, and "2 1/2" two and a half."""
    before, said = found[1], PARTS[found[2]]
    single = found[2].startswith("1")
    if before:
        return f"{figure(before)} and {'a ' if single else ''}{said}"
    return f"{'one ' if single else ''}{said}"


def phone(found: re.Match) -> str:
    groups = (found[1] or found[2], found[3], found[4])
    return ", ".join(" ".join(ONES[int(digit)] for digit in group) for group in groups)


def flight(found: re.Match) -> str:
    """ "UA 1482" as it is called: fourteen eighty-two."""
    number = found[2]
    first, last = number[:-2], number[-2:]
    end = f"oh {ONES[int(last)]}" if last[0] == "0" else whole(int(last))
    return f"{found[1]} {whole(int(first))} {'hundred' if last == '00' else end}"


def aloud(text: str) -> str:
    """What to say for what is written."""
    text = ISO_DATE.sub(iso_day, text)
    text = FLIGHT.sub(flight, PHONE.sub(phone, text))
    text = RANGE.sub(r"\1 to ", text)
    text = MONEY.sub(money, text)
    text = CLOCK.sub(clock, text)
    text = HOUR.sub(lambda found: f"{whole(int(found[1]))} {found[2].upper()}M", text)
    text = DATE.sub(day, text)
    text = re.sub(r"(?<![\w.,-])[-−](?=\d)", "minus ", text)
    text = PART.sub(part, text)
    text = DEGREES.sub(degrees, text)
    text = re.sub(rf"({FIGURE})\s?%", lambda found: f"{figure(found[1])} percent", text)
    text = re.sub(r"(\d+) ft (\d+) in\b", r"\1 feet \2 inches", text)
    text = MEASURE.sub(lambda found: f"{figure(found[1])} {UNITS[found[2]]}", text)
    text = re.sub(r"\b(NW|NE|SW|SE)\b", lambda found: COMPASS[found[1]], text)
    # What is left that would be misread: anything with a point or a comma in
    # it. An address or a version ("192.168.1.1", "v2.1.3") is left as it is.
    return re.sub(
        r"(?<![\w.])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+)(?![\w]|\.\d)",
        lambda found: figure(found[0]),
        text,
    )
