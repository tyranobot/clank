"""Graphs worth looking at: a few new ones each day and thousands to browse,
from Our World in Data (ourworldindata.org), which gives away the numbers
behind its charts. The display draws them itself (client/widgets/graphs.js),
so they can be played through the years and read with a finger.

There are no options; the source needs only `type = "graphs"`.

The source's data is the day's choice, new at midnight:

  {date, topics: [[id, label]], count, picks: [card]}
  card  {slug, title, subtitle, topic, topic_label, shape, still, brief}

`shape` is how to draw it first (see SHAPES), chosen so that a day's graphs
do not all look alike, and `brief` says in words what the numbers come to.

Three lookups, which a widget runs with action() and which change nothing:

  deck    {topic, seed, at}   more cards, each with a small `chart` to draw as
                              a thumbnail, and `next`, where the following
                              ones begin. The same seed gives the same order.
  search  {words}             cards for some words, in the same form
  chart   {slug}              the whole of one, as `shape_chart` returns it

What is held: the list of charts for each topic, read again weekly; the charts
opened lately, packed, up to KEPT_CHARTS; and which charts cannot be drawn.
"""

import asyncio
import csv
import gzip
import io
import json
import math
import random
import re
import time
from collections import OrderedDict
from datetime import date

import httpx

from desk_display import state
from desk_display.sources import FetchContext, Provider, Source, SourceError

SITE = "https://ourworldindata.org"
# What a person picks from, and the site's own topics behind each.
TOPICS: dict[str, tuple[str, list[str]]] = {
    "space": ("Space", ["Space Exploration & Satellites"]),
    "tech": ("Tech and AI", ["Artificial Intelligence", "Technological Change", "Internet"]),
    "energy": ("Energy", ["Energy", "Renewable Energy", "Electricity Mix"]),
    "climate": (
        "Climate",
        ["Climate Change", "CO2 & Greenhouse Gas Emissions", "Ozone Layer", "Wildfires"],
    ),
    "nature": (
        "Nature",
        [
            "Biodiversity",
            "Forests & Deforestation",
            "Animal Welfare",
            "Fish & Overfishing",
            "Plastic Pollution",
        ],
    ),
    "food": (
        "Food",
        ["Food Supply", "Diet Compositions", "Meat & Dairy Production", "Agricultural Production"],
    ),
    "health": ("Health", ["Life Expectancy", "Vaccination", "Smoking", "Human Height"]),
    "people": (
        "People",
        [
            "Population Growth",
            "Fertility Rate",
            "Marriages & Divorces",
            "Urbanization",
            "Age Structure",
            "Migration",
        ],
    ),
    "money": ("Money", ["Economic Growth", "Economic Inequality", "Trade & Globalization"]),
    "life": (
        "Daily life",
        [
            "Working Hours",
            "Time Use",
            "Happiness & Life Satisfaction",
            "Trust",
            "Loneliness & Social Connections",
            "Books",
            "Tourism",
            "Transport",
            "Alcohol Consumption",
        ],
    ),
    "learning": ("Learning", ["Global Education", "Literacy"]),
    "power": ("Power", ["Democracy", "War & Peace", "Nuclear Weapons", "Women's Rights"]),
}
CHARTS_PER_TOPIC = 60
CATALOGUE_SECONDS = 7 * 86400
# The list is good for a while past that if the site cannot be reached.
CATALOGUE_KEPT_SECONDS = 60 * 86400
MAX_CATALOGUE = 3000
MAX_CSV_BYTES = 12_000_000
MAX_OTHER_BYTES = 2_000_000
AT_ONCE = 6
KEPT_CHARTS = 120
MAX_UNUSABLE = 2000
UNUSABLE_SECONDS = 30 * 86400

SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{1,160}")
MAX_WORDS = 80
PICKS = 8
DECK_CARDS = 9
# How many charts a deck may try before it is handed over as it is.
DECK_TRIES = 24
SEARCH_CARDS = 18

MOST_TIMES = 80
MOST_ROWS = 260
MOST_GROUPS = 24
MOST_PARTS = 9
MOST_PLACES = 12
# A thumbnail's share of the above.
SMALL_TIMES = 32
SMALL_ROWS = 24

# How a chart can be drawn.
SHAPES = ("map", "bubbles", "race", "lines", "stream", "stripes", "swarm")
# What each of the day's graphs would like to be, the large one first. The
# large one takes turns.
HEROES = ("map", "bubbles", "race")
WISHES = ("race", "stream", "swarm", "lines", "stripes", "bubbles", "map", "lines")
# Left out of the day's choice, which nobody asked for by name: it is a page
# to enjoy. They are still found by topic and by words.
NOT_UNASKED = re.compile(
    r"suicid|self-harm|sexual|rape|genital|child-mort|infant|stillb|maternal-mort|homicide"
    r"|abuse|famine|genocide",
)
COUNTRY = re.compile(r"[A-Z]{3}|OWID_KOS")
WELL_KNOWN = (
    "World",
    "United States",
    "China",
    "India",
    "United Kingdom",
    "Germany",
    "Japan",
    "Brazil",
    "France",
    "South Africa",
    "Australia",
    "Europe",
    "Asia",
    "Africa",
)
MARKUP = re.compile(r"\[([^\]]+)\]\([^)]*\)")

# topic -> [{slug, title, subtitle}], and when it was read.
catalogue: dict = {"read_at": 0.0, "topics": {}}
# slug -> until when not to try it again.
unusable: dict[str, float] = {}
# slug -> the chart as packed JSON, the least recently used first.
charts: OrderedDict[str, bytes] = OrderedDict()
reading = asyncio.Lock()
gate = asyncio.Semaphore(AT_ONCE)


class CannotDraw(Exception):
    """A chart whose numbers are not given away, or make no picture here."""


# ---- Reading the site ----


async def read(context: FetchContext, address: str, most: int, params: dict | None = None) -> str:
    async with gate, context.client.stream("GET", address, params=params, timeout=30) as response:
        if response.status_code in (403, 404, 410):
            raise CannotDraw(f"The site answered {response.status_code}")
        response.raise_for_status()
        body = bytearray()
        async for part in response.aiter_bytes():
            body += part
            if len(body) > most:
                raise CannotDraw("Too large")
    return body.decode("utf-8", errors="replace")


async def search_site(context: FetchContext, params: dict) -> list[dict]:
    text = await read(context, f"{SITE}/api/search", MAX_OTHER_BYTES, {"type": "charts", **params})
    found = {}
    for one in json.loads(text).get("results") or []:
        slug = str(one.get("slug") or "")
        if one.get("type") == "chart" and SLUG.fullmatch(slug) and slug not in found:
            found[slug] = {
                "slug": slug,
                "title": plain(one.get("title"), 120),
                "subtitle": plain(one.get("subtitle"), 160),
            }
    return list(found.values())


async def read_catalogue(context: FetchContext) -> dict:
    """The charts for each topic, read from the site when the list is old."""
    async with reading:
        if not catalogue["topics"]:
            saved = state.recall("graphs.catalogue", within=CATALOGUE_KEPT_SECONDS)
            if isinstance(saved, dict) and saved.get("topics"):
                catalogue.update(read_at=saved["read_at"], topics=saved["topics"])
                unusable.update(saved.get("unusable") or {})
                state.keep("graphs.catalogue", catalogue_to_keep, every=state.SLOW_SAVE_SECONDS)
        if catalogue["topics"] and time.time() - catalogue["read_at"] < CATALOGUE_SECONDS:
            return catalogue["topics"]
        asked = [(name, tag) for name, (_label, tags) in TOPICS.items() for tag in tags]
        answers = await asyncio.gather(
            *(
                search_site(context, {"topics": tag, "hitsPerPage": CHARTS_PER_TOPIC})
                for _name, tag in asked
            ),
            return_exceptions=True,
        )
        topics: dict[str, list[dict]] = {name: [] for name in TOPICS}
        seen: set[str] = set()
        for (name, _tag), found in zip(asked, answers, strict=True):
            if isinstance(found, BaseException):
                continue
            for card in found:
                if card["slug"] not in seen and len(seen) < MAX_CATALOGUE:
                    seen.add(card["slug"])
                    topics[name].append(card)
        if seen:
            catalogue.update(read_at=time.time(), topics=topics)
            state.keep("graphs.catalogue", catalogue_to_keep, every=state.SLOW_SAVE_SECONDS)
        elif not catalogue["topics"]:
            raise SourceError("Our World in Data could not be reached")
        return catalogue["topics"]


def catalogue_to_keep() -> dict:
    now = time.time()
    return {**catalogue, "unusable": {slug: at for slug, at in unusable.items() if at > now}}


async def read_chart(context: FetchContext, slug: str) -> dict:
    """One chart, from what is held or from the site. Raises CannotDraw."""
    packed = charts.get(slug)
    if packed is not None:
        charts.move_to_end(slug)
        return json.loads(await asyncio.to_thread(gzip.decompress, packed))
    if unusable.get(slug, 0) > time.time():
        raise CannotDraw("Not one that can be drawn")
    base = f"{SITE}/grapher/{slug}"
    names = {"useColumnShortNames": "true"}
    try:
        settings, about, numbers = await asyncio.gather(
            read(context, f"{base}.config.json", MAX_OTHER_BYTES),
            read(context, f"{base}.metadata.json", MAX_OTHER_BYTES, names),
            read(context, f"{base}.csv", MAX_CSV_BYTES, {"csvType": "full", **names}),
        )
        chart = await asyncio.to_thread(
            shape_chart, slug, numbers, json.loads(settings), json.loads(about)
        )
    except (CannotDraw, ValueError, KeyError, TypeError) as error:
        while len(unusable) >= MAX_UNUSABLE:
            unusable.pop(next(iter(unusable)))
        unusable[slug] = time.time() + UNUSABLE_SECONDS
        raise CannotDraw(str(error)) from error
    charts[slug] = await asyncio.to_thread(
        lambda: gzip.compress(json.dumps(chart, separators=(",", ":")).encode())
    )
    while len(charts) > KEPT_CHARTS:
        charts.popitem(last=False)
    return chart


# ---- Making sense of a chart's numbers ----


def plain(text: object, most: int) -> str:
    """Words from the site without its link marks, cut at a word."""
    words = " ".join(MARKUP.sub(r"\1", str(text or "")).replace("**", "").split())
    return words if len(words) <= most else words[:most].rsplit(" ", 1)[0].rstrip(",;:") + "…"


def number(text: str) -> float | None:
    try:
        value = float(text)
    except ValueError:
        return None
    return float(f"{value:.5g}") if math.isfinite(value) else None


def moment(text: str) -> tuple[float, str]:
    """A year, or a day such as 2024-05-01, as a number of years and as
    written."""
    if re.fullmatch(r"-?\d{1,6}", text):
        year = int(text)
        return float(year), f"{-year:,} BCE" if year < 0 else str(year)
    day = date.fromisoformat(text)
    return round(day.year + (day.timetuple().tm_yday - 1) / 365.25, 4), text


def thin(count: int, most: int) -> list[int]:
    """Which of `count` moments to keep, evenly spread, the last always."""
    if count <= most:
        return list(range(count))
    return sorted({round(at * (count - 1) / (most - 1)) for at in range(most)})


def shape_chart(slug: str, text: str, settings: dict, about: dict) -> dict:
    """A chart in the form the display draws.

    {slug, title, subtitle, source, note, about, link, unit, short_unit, measure,
     mode, shapes, times, labels, projected_from, selected, steps, brief} and,
    by `mode`:

      places   rows: [{name, code, group, values}], one value per time
      parts    parts: [name], places: {place: [[values of a part], ...]}
      bubbles  rows: [{name, code, region, x, y, size}], x_measure, x_unit,
               x_log, y_log
    """
    reader = csv.reader(io.StringIO(text))
    header = next(reader)
    when_at = next((at for at, name in enumerate(header) if name in ("year", "day")), None)
    if when_at is None or header[0] != "entity":
        raise CannotDraw("No times")
    code_at = header.index("code") if "code" in header else None
    first = when_at + 1
    lines = [line for line in reader if len(line) == len(header)]
    names = header[first:]
    numeric = [
        at
        for at in range(len(names))
        if (some := [line[first + at] for line in lines if line[first + at]])
        and all(number(value) is not None for value in some[:200])
    ]
    if not numeric or not lines:
        raise CannotDraw("No numbers")

    chart = about.get("chart") or {}
    columns = about.get("columns") or {}
    kinds = settings.get("chartTypes") or ["LineChart", "DiscreteBar"]
    known = {name: columns.get(name) or {} for name in names}
    result = {
        "slug": slug,
        "title": plain(chart.get("title") or settings.get("title"), 160),
        "subtitle": plain(chart.get("subtitle"), 400),
        "source": plain(chart.get("citation"), 200),
        "note": plain(chart.get("note"), 400),
        "about": plain(known[names[numeric[0]]].get("descriptionShort"), 600),
        "link": f"{SITE}/grapher/{slug}",
        "selected": [str(name) for name in settings.get("selectedEntityNames") or []][:8],
    }
    codes = {line[0]: line[code_at] if code_at is not None else "" for line in lines}

    if "ScatterPlot" in kinds and len(numeric) >= 2:
        fill_bubbles(result, lines, codes, names, numeric, known, settings, first, when_at)
    else:
        kept = [
            at for at in numeric if not re.search(r"(_|^)(lower|upper|low|high)(_|$)", names[at])
        ] or numeric
        merged = estimate_and_projection(lines, names, kept, first)
        units = {str(known[names[at]].get("unit") or "") for at in kept}
        stacked = any(kind.startswith("Stacked") for kind in kinds)
        if merged is None and len(kept) >= 2 and len(units) == 1:
            fill_parts(result, lines, codes, names, kept, known, first, when_at, stacked)
        else:
            fill_places(result, lines, codes, names, kept, merged, known, first, when_at, stacked)
            custom = ((settings.get("map") or {}).get("colorScale") or {}).get(
                "customNumericValues"
            ) or []
            result["steps"] = colour_steps(result, custom)
    if not result["shapes"]:
        raise CannotDraw("Too few numbers to draw")
    if not result["projected_from"]:
        # Years still to come are what somebody expects, whatever the chart says.
        ahead = [at for at, when in enumerate(result["times"]) if when >= date.today().year + 1]
        result["projected_from"] = ahead[0] if ahead and ahead[0] > 0 else None
    result["brief"] = in_words(result)
    return result


def estimate_and_projection(
    lines: list[list[str]], names: list[str], kept: list[int], first: int
) -> tuple[int, int] | None:
    """The columns of what was and of what is expected, where a chart has the
    two apart: they are one line, and the display says where it turns."""
    ahead = [at for at in kept if re.search(r"project|medium|forecast", names[at])]
    if len(kept) != 2 or len(ahead) != 1:
        return None
    was = next(at for at in kept if at != ahead[0])
    both = sum(1 for line in lines if line[first + was] and line[first + ahead[0]])
    return (was, ahead[0]) if both < len(lines) * 0.05 else None


def moments_of(lines: list[list[str]], when_at: int, wanted) -> tuple[list[str], dict[str, int]]:
    """The times worth keeping, in order as written, and each one's place."""
    written = {line[when_at] for line in lines if wanted(line)}
    ordered = sorted(written, key=lambda text: moment(text)[0])
    kept = [ordered[at] for at in thin(len(ordered), MOST_TIMES)]
    return kept, {text: at for at, text in enumerate(kept)}


def measure_of(known: dict) -> dict:
    return {
        "measure": plain(known.get("titleShort") or known.get("titleLong"), 90),
        "unit": plain(known.get("unit"), 60),
        "short_unit": plain(known.get("shortUnit"), 12),
    }


def fill_places(result, lines, codes, names, kept, merged, known, first, when_at, stacked) -> None:
    use = merged or (kept[0],)
    times, place = moments_of(lines, when_at, lambda line: any(line[first + at] for at in use))
    rows: dict[str, list] = {}
    turns = None
    for line in lines:
        at = place.get(line[when_at])
        if at is None:
            continue
        for column in use:
            value = number(line[first + column]) if line[first + column] else None
            if value is not None:
                rows.setdefault(line[0], [None] * len(times))[at] = value
                if merged and column == merged[1]:
                    turns = at if turns is None else min(turns, at)
    coded = sum(1 for name in rows if COUNTRY.fullmatch(codes[name]))
    listed = []
    for name, values in rows.items():
        country = bool(COUNTRY.fullmatch(codes[name]))
        listed.append(
            {
                "name": plain(name, 60),
                "code": codes[name] if country else "",
                # A continent, an income group, the world: not one of the
                # things being compared, where there are countries.
                "group": coded >= 8 and not country,
                "values": values,
            }
        )
    wanted = result["selected"]
    listed.sort(
        key=lambda row: (
            row["name"] not in wanted,
            row["name"] not in WELL_KNOWN,
            -(latest(row["values"]) or 0),
        )
    )
    groups = [row for row in listed if row["group"]][:MOST_GROUPS]
    singles = [row for row in listed if not row["group"]][: MOST_ROWS - len(groups)]
    result.update(
        mode="places",
        times=[moment(text)[0] for text in times],
        labels=[moment(text)[1] for text in times],
        projected_from=turns,
        rows=singles + groups,
        **measure_of(known[names[use[0]]]),
    )
    count, moments = len(singles), len(times)
    low = min((value for row in listed for value in row["values"] if value is not None), default=0)
    shapes = []
    if coded >= 60:
        shapes.append("map")
    if count >= 5:
        shapes.append("race")
    if moments >= 5:
        shapes.append("lines")
    if count >= 40:
        shapes.append("swarm")
    if moments >= 12 and count >= 5:
        shapes.append("stripes")
    if stacked and moments >= 8 and 2 <= len(listed) <= 14 and low >= 0:
        shapes.insert(0, "stream")
    result["shapes"] = shapes


def fill_parts(result, lines, codes, names, kept, known, first, when_at, stacked) -> None:
    kept = kept[:MOST_PARTS]
    times, place = moments_of(lines, when_at, lambda line: any(line[first + at] for at in kept))
    full: dict[str, int] = {}
    for line in lines:
        full[line[0]] = full.get(line[0], 0) + sum(1 for at in kept if line[first + at])
    order = [*result["selected"], *WELL_KNOWN, *sorted(full, key=full.get, reverse=True)]
    chosen = [name for name in dict.fromkeys(order) if full.get(name, 0) >= len(kept)][:MOST_PLACES]
    places = {name: [[None] * len(times) for _ in kept] for name in chosen}
    for line in lines:
        at = place.get(line[when_at])
        if at is not None and line[0] in places:
            for part, column in enumerate(kept):
                places[line[0]][part][at] = number(line[first + column] or "x")
    if not places:
        raise CannotDraw("No place with every part")
    values = [value for rows in places.values() for row in rows for value in row]
    shapes = []
    if stacked and len(times) >= 5 and all(value is None or value >= 0 for value in values):
        shapes.append("stream")
    if len(times) >= 5:
        shapes.append("lines")
    if len(kept) >= 4:
        shapes.append("race")
    result.update(
        mode="parts",
        times=[moment(text)[0] for text in times],
        labels=[moment(text)[1] for text in times],
        projected_from=None,
        parts=[
            plain(known[names[at]].get("titleShort") or names[at].replace("_", " "), 48)
            for at in kept
        ],
        places=places,
        shapes=shapes,
        **{**measure_of(known[names[kept[0]]]), "measure": ""},
    )


def fill_bubbles(result, lines, codes, names, numeric, known, settings, first, when_at) -> None:
    y, x = numeric[0], numeric[1]
    size = next((at for at in numeric[2:] if "population" in names[at]), None)
    region = next((at for at, name in enumerate(names) if "region" in name), None)
    both: dict[str, int] = {}
    regions: dict[str, str] = {}
    for line in lines:
        if region is not None and line[first + region]:
            regions[line[0]] = line[first + region]
        if line[first + x] and line[first + y] and COUNTRY.fullmatch(codes[line[0]]):
            both[line[when_at]] = both.get(line[when_at], 0) + 1
    # Only the years with enough places in them to make a picture.
    enough = max(12, max(both.values(), default=0) * 0.4)
    good = {text for text, count in both.items() if count >= enough}
    times, place = moments_of(lines, when_at, lambda line: line[when_at] in good)
    rows: dict[str, dict] = {}
    for line in lines:
        at = place.get(line[when_at])
        if at is None or not COUNTRY.fullmatch(codes[line[0]]):
            continue
        if not (line[first + x] and line[first + y]):
            continue
        row = rows.setdefault(
            line[0],
            {
                "name": plain(line[0], 60),
                "code": codes[line[0]],
                "region": plain(regions.get(line[0]), 30),
                "x": [None] * len(times),
                "y": [None] * len(times),
                "size": 0,
            },
        )
        row["x"][at], row["y"][at] = number(line[first + x]), number(line[first + y])
        if size is not None and line[first + size]:
            row["size"] = number(line[first + size]) or row["size"]
    if len(rows) < 12:
        raise CannotDraw("Too few places with both numbers")
    across = measure_of(known[names[x]])

    def is_log(axis: str, key: str) -> bool:
        low = min(value for row in rows.values() for value in row[key] if value is not None)
        return (settings.get(axis) or {}).get("scaleType") == "log" and low > 0

    result.update(
        mode="bubbles",
        times=[moment(text)[0] for text in times],
        labels=[moment(text)[1] for text in times],
        projected_from=None,
        rows=sorted(rows.values(), key=lambda row: -row["size"]),
        shapes=["bubbles"],
        x_measure=across["measure"],
        x_unit=across["unit"],
        x_short_unit=across["short_unit"],
        x_log=is_log("xAxis", "x"),
        y_log=is_log("yAxis", "y"),
        **measure_of(known[names[y]]),
    )


def latest(values: list) -> float | None:
    return next((value for value in reversed(values) if value is not None), None)


def colour_steps(chart: dict, custom: list) -> list[float]:
    """Up to six numbers that divide a map's colours: the site's own where it
    gives them, and otherwise round ones with as many places between each."""
    last = sorted(
        value
        for row in chart["rows"]
        if not row["group"] and (value := latest(row["values"])) is not None
    )
    if len(last) < 5:
        return []
    given = sorted({float(value) for value in custom if isinstance(value, int | float)})
    given = [value for value in given if last[0] < value < last[-1]]
    if len(given) >= 3:
        return [given[at] for at in thin(len(given), 6)]
    steps = []
    for share in (1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7):
        value = last[int(share * (len(last) - 1))]
        digits = 2 if abs(value) < 10 or last[-1] < 3 * abs(value) else 1
        value = float(f"{value:.{digits}g}")
        if value not in steps and last[0] < value < last[-1]:
            steps.append(value)
    return sorted(steps)


def say(value: float, chart: dict) -> str:
    if abs(value) >= 1e12:
        text = f"{value / 1e12:.3g} trillion"
    elif abs(value) >= 1e9:
        text = f"{value / 1e9:.3g} billion"
    elif abs(value) >= 1e6:
        text = f"{value / 1e6:.3g} million"
    elif abs(value) >= 1000:
        text = f"{value:,.0f}"
    else:
        text = f"{value:.3g}"
    unit = chart.get("short_unit") or ""
    if unit.startswith("$"):
        return f"${text}"
    if "%" in (unit, chart["unit"]):
        return f"{text}%"
    return f"{text} {chart['unit']}" if chart["unit"] and len(chart["unit"]) <= 24 else text


def in_words(chart: dict) -> str:
    """What the numbers come to, in a sentence that is only ever read off them."""
    when = chart["labels"][-1]
    if chart["mode"] == "bubbles":
        return f"{len(chart['rows'])} countries, {chart['labels'][0]} to {when}"
    if chart["mode"] == "parts":
        place, rows = next(iter(chart["places"].items()))
        at = (chart["projected_from"] or len(chart["times"])) - 1
        when = chart["labels"][at]
        ends = [(value, part) for part, row in enumerate(rows) if (value := row[at]) is not None]
        if not ends:
            return ""
        value, part = max(ends)
        return f"Largest in {when}, {place}: {chart['parts'][part]}, {say(value, chart)}"
    at = len(chart["times"]) - 1
    if chart["projected_from"]:
        at = chart["projected_from"] - 1
    # The last time that most of them have a number for.
    singles = [row for row in chart["rows"] if not row["group"]]
    counts = [sum(row["values"][time] is not None for row in singles) for time in range(at + 1)]
    at = max(time for time, count in enumerate(counts) if count >= max(counts) * 0.6)
    ends = [(row["values"][at], row["name"]) for row in singles if row["values"][at] is not None]
    (low, lowest), (high, highest) = min(ends), max(ends)
    if len(ends) < 2 or low == high:
        return ""
    text = f"Highest in {chart['labels'][at]}: {highest}, {say(high, chart)}"
    same = sum(value == low for value, _name in ends)
    return (
        text if same > 1 or 0 < abs(low) < 0.001 else f"{text}. Lowest: {lowest}, {say(low, chart)}"
    )


def small(chart: dict, shape: str) -> dict:
    """As much of a chart as a thumbnail in one shape needs."""
    still = shape in ("map", "swarm", "race", "bubbles")
    count = len(chart["times"])
    keep = thin(count, SMALL_TIMES)
    if still:
        # One moment: the last with nearly everything in it.
        rows = [row for row in chart.get("rows", []) if not row.get("group")]
        key = "x" if chart["mode"] == "bubbles" else "values"
        counts = [sum(row[key][at] is not None for row in rows) for at in range(count)]
        end = chart["projected_from"] or count
        best = max(counts[:end], default=0)
        keep = [max((at for at in range(end) if counts[at] >= best * 0.8), default=count - 1)]
    less = {
        **{key: value for key, value in chart.items() if key not in ("rows", "places", "about")},
        "times": [chart["times"][at] for at in keep],
        "labels": [chart["labels"][at] for at in keep],
        "projected_from": None,
    }
    if chart["mode"] == "parts":
        place, rows = next(iter(chart["places"].items()))
        less["places"] = {place: [[row[at] for at in keep] for row in rows]}
    elif chart["mode"] == "bubbles":
        less["rows"] = [
            {**row, "x": [row["x"][at] for at in keep], "y": [row["y"][at] for at in keep]}
            for row in chart["rows"]
        ]
    else:
        rows = chart["rows"]
        if shape == "race":
            rows = sorted(
                (row for row in rows if not row["group"] and row["values"][keep[0]] is not None),
                key=lambda row: -row["values"][keep[0]],
            )[:10]
        elif shape in ("lines", "stripes"):
            wanted = [row for row in rows if row["name"] in chart["selected"]]
            others = [row for row in rows if row not in wanted and not row["group"]]
            rows = (wanted + others)[:SMALL_ROWS]
        less["rows"] = [{**row, "values": [row["values"][at] for at in keep]} for row in rows]
    return less


# ---- Choosing ----


def card_of(chart: dict, topic: str, shape: str) -> dict:
    return {
        "slug": chart["slug"],
        "title": chart["title"],
        "subtitle": plain(chart["subtitle"], 160),
        "topic": topic,
        "topic_label": TOPICS[topic][0] if topic in TOPICS else "",
        "shape": shape,
        # Too few times to be played through.
        "still": len(chart["times"]) < 5,
        "brief": chart["brief"],
    }


async def try_charts(context: FetchContext, slugs: list[str]) -> dict[str, dict]:
    """Those of some charts that can be drawn. One that failed because the
    site did not answer is left out this time and tried again another."""
    found = await asyncio.gather(
        *(read_chart(context, slug) for slug in slugs), return_exceptions=True
    )
    for one in found:
        if isinstance(one, BaseException) and not isinstance(
            one, CannotDraw | httpx.HTTPError | OSError
        ):
            raise one
    return {
        slug: one
        for slug, one in zip(slugs, found, strict=True)
        if not isinstance(one, BaseException)
    }


def has_little_past(chart: dict) -> bool:
    if len(chart["times"]) < 10:
        return True
    if chart["mode"] == "parts":
        return False
    key = "x" if chart["mode"] == "bubbles" else "values"
    rows = [row[key] for row in chart["rows"]]
    return sum(value is not None for row in rows for value in row) < 0.25 * len(rows) * len(rows[0])


def drawable(card: dict) -> bool:
    return unusable.get(card["slug"], 0) <= time.time()


async def todays_graphs(source: Source, context: FetchContext, key: str) -> dict:
    """The day's graphs: the same all day, and different tomorrow."""
    topics = await read_catalogue(context)
    day = date.fromisoformat(key.split()[-1]).toordinal()
    turns = random.Random(day)
    asked: list[tuple[str, str]] = []
    pairs: list[tuple[str, str]] = []
    for topic, cards in topics.items():
        fit = [card["slug"] for card in cards if not NOT_UNASKED.search(card["slug"])]
        # Each topic goes through its charts in an order of its own, two a
        # day, so that none comes round again until all have been.
        random.Random(topic).shuffle(fit)
        asked += [(fit[(day * 2 + more) % len(fit)], topic) for more in range(2) if fit]
        pairs += [(slug, topic) for slug in fit if "-vs-" in slug]
    turns.shuffle(asked)
    if pairs:
        asked += [pairs[(day * 3 + more) % len(pairs)] for more in range(3)]
    topic_of = dict(reversed(asked))
    held = await try_charts(context, list(topic_of))
    picks: list[dict] = []
    used: dict[str, int] = {}
    for wish in (HEROES[day % len(HEROES)], *WISHES)[:PICKS]:
        left = [
            chart for slug, chart in held.items() if all(slug != pick["slug"] for pick in picks)
        ]
        if not left:
            break
        # First what can be drawn that way, then what has a past to show,
        # then a topic not yet on the page.
        chart = min(
            left,
            key=lambda one: (
                wish not in one["shapes"],
                wish != "swarm" and has_little_past(one),
                # Everybody ends at a hundred: no race.
                wish == "race" and "%" in (one["unit"], one["short_unit"]),
                used.get(topic_of[one["slug"]], 0),
            ),
        )
        topic = topic_of[chart["slug"]]
        used[topic] = used.get(topic, 0) + 1
        shape = wish if wish in chart["shapes"] else chart["shapes"][0]
        picks.append(card_of(chart, topic, shape))
    if not picks:
        raise SourceError("Our World in Data could not be reached")
    return {
        "date": key.split()[-1],
        "topics": [[name, label] for name, (label, _tags) in TOPICS.items()],
        "count": sum(len(cards) for cards in topics.values()),
        "picks": picks,
    }


def with_thumbnails(charts_found: dict[str, dict], topic_of: dict[str, str], start: int) -> list:
    """Cards that take turns at the shapes their charts allow."""
    cards = []
    lately: list[str] = []
    for slug, chart in charts_found.items():
        shapes = chart["shapes"]
        shape = min(
            shapes,
            key=lambda one: (lately.count(one), (shapes.index(one) + start) % len(shapes)),
        )
        lately = [*lately[-4:], shape]
        cards.append({**card_of(chart, topic_of[slug], shape), "chart": small(chart, shape)})
    return cards


async def deal(source: Source, context: FetchContext, params: dict) -> dict:
    """The next few cards of a topic, or of everything."""
    topics = await read_catalogue(context)
    topic = str(params.get("topic") or "all")
    if topic != "all" and topic not in TOPICS:
        raise SourceError("There is no such topic")
    try:
        start = min(max(int(params.get("at") or 0), 0), MAX_CATALOGUE)
    except (TypeError, ValueError):
        raise SourceError("Bad value for at") from None
    topic_of = {
        card["slug"]: name
        for name, cards in topics.items()
        if topic in ("all", name)
        for card in cards
    }
    order = sorted(topic_of)
    random.Random(f"{topic} {str(params.get('seed') or '')[:40]}").shuffle(order)
    found: dict[str, dict] = {}
    at, most = start, min(start + DECK_TRIES, len(order))
    while at < most and len(found) < DECK_CARDS:
        batch = order[at : min(at + DECK_CARDS - len(found), most)]
        at += len(batch)
        wanted = [slug for slug in batch if unusable.get(slug, 0) <= time.time()]
        found.update(await try_charts(context, wanted))
    return {
        "cards": with_thumbnails(found, topic_of, start),
        "next": at if at < len(order) else None,
        "count": len(order),
    }


async def look_up(source: Source, context: FetchContext, params: dict) -> dict:
    words = " ".join(str(params.get("words") or "").split())
    if not words or len(words) > MAX_WORDS:
        raise SourceError("Say what to look for in a few words")
    cards = await search_site(context, {"q": words, "hitsPerPage": 40})
    topic_of = {
        card["slug"]: name for name, listed in catalogue["topics"].items() for card in listed
    }
    wanted = [card["slug"] for card in cards if drawable(card)][:SEARCH_CARDS]
    found = await try_charts(context, wanted)
    return {
        "cards": with_thumbnails(found, {slug: topic_of.get(slug, "") for slug in wanted}, 0),
        "next": None,
        "count": len(found),
    }


async def whole_chart(source: Source, context: FetchContext, params: dict) -> dict:
    slug = str(params.get("slug") or "")
    if not SLUG.fullmatch(slug):
        raise SourceError("Bad value for slug")
    try:
        return await read_chart(context, slug)
    except CannotDraw:
        raise SourceError("That graph's numbers are not there to draw") from None


def key_of(source: Source, context: FetchContext, client_values: dict) -> str:
    return f"graphs {date.today().isoformat()}"


GRAPHS_PROVIDER = Provider(
    key=key_of,
    fetch=todays_graphs,
    actions={"deck": deal, "search": look_up, "chart": whole_chart},
    lookups=frozenset({"deck", "search", "chart"}),
)
