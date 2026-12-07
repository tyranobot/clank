"""Alerts: things a dashboard asks to be told about while nobody is looking.

A layout may carry `alerts`, a list of rules. Each names a source to watch and
what about it is worth saying, and how loudly the displays should say it:

  {
    "id": "outage",
    "title": "An AI service is having trouble",
    "when": {"source": ["status_claude", "status_openai"], "path": "state", "is_not": "none"},
    "say": "{name}: {words}",
    "do": "banner",
    "tab": "AI services"
  }

`when` is the condition, in the shape a tab's `when` has, with more to it:

  source           one source's name, or a list of them, each watched by itself
  path             a dotted way into the data ("disks.0.percent"), or
  select           a JMESPath expression, for anything a path cannot reach
  is, is_not,      what the value there must be. With none of them it is so
  above, below     when there is anything there at all
  new              true: the value is a list, and the alert is for each thing
                   that joins it (an email, an incident). `key` names the field
                   that tells one item from another
  within_minutes   with `time`: the value is a list, and the alert is for each
                   item whose `time` field is that close ahead (a meeting)
  changes          true: the alert is for each time the value changes (a score)

A rule may go by the clock instead, and then names no source:

  at               a time of day, "07:00" (24 hours): the alert is raised then
  until            when it stops being so, "08:30"; an hour after `at` if left out
  days             "daily" (the default), "weekdays", "weekends", or a list of
                   days: ["monday", "thursday"]

With "do": "switch" that is a dashboard that comes up by itself at a set time:
the drive to work on weekday mornings. {time} and {day} may be used in `say`.

An alert is only ever shown. It is never spoken and never starts a
conversation: Clank speaks only when a person has spoken to him.

An alert is raised when its condition becomes so, not for as long as it stays
so. `do` is one of LEVELS: a mark on the dashboard's dot, a banner over
whatever is showing, or the display switching to the dashboard when nobody is
using it. `say` is the line shown, with {fields} filled from the data (or from
the item, for a list), {value} with the value itself and {source} with the
source's label. `widget` and `tab`
say where on the dashboard to land. `rest_minutes` is how long before the same
alert may be raised again.

Nothing here is kept on disk but the one small settings file. What has been
raised is held in memory and starts empty with the server; the first look
after a start only learns how things stand, so a restart raises nothing.
"""

import asyncio
import collections
import contextlib
import json
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import jmespath
from jmespath.exceptions import JMESPathError

from desk_display import state

# From quietest to loudest. "off" keeps the rule but does not watch.
LEVELS = ("off", "mark", "banner", "switch")
MAX_ALERTS = 12
MAX_SOURCES = 30
MAX_TITLE = 80
MAX_SAY = 200
MAX_TEXT = 140
ID_PATTERN = re.compile(r"[a-z0-9][a-z0-9_-]{0,39}")
FIELD = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
CONDITIONS = ("is", "is_not", "above", "below")
CLOCK_TIME = re.compile(r"([01]\d|2[0-3]):([0-5]\d)")
DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
DAY_SETS = {"daily": DAYS, "weekdays": DAYS[:5], "weekends": DAYS[5:]}
# How long a rule that goes by the clock stays so when it gives no `until`.
CLOCK_MINUTES = 60
# Stands in for a source's name in a rule that goes by the clock.
CLOCK = ""
# The settings a person changes from a display: {"paused": bool}.
SETTINGS_FILE = ".alerts.json"
LOOK_SECONDS = 15
# An alert nobody has looked at is dropped after this long.
OPEN_SECONDS = 12 * 3600
RECENT_KEPT = 30
# How many items of a list are remembered as already seen, per rule.
KNOWN_KEPT = 500
# An alert for something becoming so is not raised again within this long,
# unless the rule says otherwise: a value hovering at its limit would nag.
REST_MINUTES = 10


def check_alerts(layout: dict, tabs: list[str]) -> None:
    """Raise ValueError unless the layout's alerts have the shape described above."""
    alerts = layout.get("alerts", [])
    if not isinstance(alerts, list) or len(alerts) > MAX_ALERTS:
        raise ValueError(f"alerts is a list of at most {MAX_ALERTS} rules")
    widgets = {widget.get("id") for widget in layout.get("widgets", []) if isinstance(widget, dict)}
    seen = set()
    for alert in alerts:
        if not isinstance(alert, dict):
            raise ValueError("Each alert is an object")  # noqa: TRY004
        name = alert.get("id")
        if not isinstance(name, str) or not ID_PATTERN.fullmatch(name) or name in seen:
            raise ValueError("Each alert needs its own id: lowercase letters, digits, - and _")
        seen.add(name)
        title = alert.get("title")
        if not isinstance(title, str) or not title.strip() or len(title) > MAX_TITLE:
            raise ValueError(f"Alert '{name}' needs a title of at most {MAX_TITLE} characters")
        if alert.get("do", "mark") not in LEVELS:
            raise ValueError(f"Alert '{name}': do is one of {', '.join(LEVELS)}")
        say = alert.get("say", "")
        if not isinstance(say, str) or len(say) > MAX_SAY:
            raise ValueError(f"Alert '{name}': say is text of at most {MAX_SAY} characters")
        if "widget" in alert and alert["widget"] not in widgets:
            raise ValueError(f"Alert '{name}' names a widget that is not on the dashboard")
        if "tab" in alert and alert["tab"] not in tabs:
            raise ValueError(f"Alert '{name}' names a tab that is not in tabs")
        rest = alert.get("rest_minutes", 0)
        if isinstance(rest, bool) or not isinstance(rest, (int, float)) or rest < 0:
            raise ValueError(f"Alert '{name}': rest_minutes is a number of minutes")
        check_when(name, alert.get("when"))


def check_when(name: str, when: object) -> None:
    if not isinstance(when, dict):
        raise ValueError(f"Alert '{name}' needs a when object")  # noqa: TRY004
    if "at" in when:
        check_clock(name, when)
        return
    sources = source_names(when)
    if not sources or len(sources) > MAX_SOURCES:
        raise ValueError(f"Alert '{name}': when.source is a source's name, or a list of them")
    if not isinstance(when.get("path", ""), str) or not isinstance(when.get("select", ""), str):
        raise ValueError(f"Alert '{name}': path and select are text")  # noqa: TRY004
    if when.get("select"):
        try:
            jmespath.compile(when["select"])
        except JMESPathError as error:
            raise ValueError(f"Alert '{name}': select is not valid: {error}") from None
    for side in ("above", "below", "within_minutes"):
        if side in when and (
            isinstance(when[side], bool) or not isinstance(when[side], (int, float))
        ):
            raise ValueError(f"Alert '{name}': {side} is a number")
    if "within_minutes" in when and not isinstance(when.get("time"), str):
        raise ValueError(
            f"Alert '{name}': within_minutes needs time, the field that holds the time"
        )
    kinds = [kind for kind in ("new", "changes", "within_minutes") if when.get(kind)]
    if len(kinds) > 1:
        raise ValueError(f"Alert '{name}': use one of new, changes and within_minutes")


def check_clock(name: str, when: dict) -> None:
    """Raise ValueError unless a rule that goes by the clock is well made."""
    extra = sorted(set(when) - {"at", "until", "days"})
    if extra:
        raise ValueError(f"Alert '{name}': a rule with at takes only until and days as well")
    if minutes_of(when["at"]) is None:
        raise ValueError(f"Alert '{name}': at is a time of day, as 07:00")
    if "until" in when and (minutes_of(when["until"]) or 0) <= minutes_of(when["at"]):
        raise ValueError(f"Alert '{name}': until is a time of day later than at, as 08:30")
    if not days_of(when):
        raise ValueError(
            f"Alert '{name}': days is daily, weekdays, weekends, or a list of days by name"
        )


def minutes_of(written: object) -> int | None:
    """A time of day written "07:00", as minutes since midnight."""
    found = CLOCK_TIME.fullmatch(written) if isinstance(written, str) else None
    return int(found.group(1)) * 60 + int(found.group(2)) if found else None


def days_of(when: dict) -> tuple[str, ...]:
    """The days a rule that goes by the clock is for; none if badly written."""
    days = when.get("days", "daily")
    if isinstance(days, str):
        return DAY_SETS.get(days, ())
    if isinstance(days, list) and days and all(day in DAYS for day in days):
        return tuple(days)
    return ()


def clock_so(when: dict, now: float) -> bool:
    """Whether it is now within the time a rule that goes by the clock names."""
    at = datetime.fromtimestamp(now)
    minutes = at.hour * 60 + at.minute
    start = minutes_of(when["at"])
    end = minutes_of(when.get("until")) or min(start + CLOCK_MINUTES, 24 * 60)
    return DAYS[at.weekday()] in days_of(when) and start <= minutes < end


def source_names(when: dict) -> list[str]:
    if "at" in when:
        return []
    named = when.get("source")
    names = named if isinstance(named, list) else [named]
    return (
        [name for name in names if isinstance(name, str) and name]
        if all(isinstance(name, str) and name for name in names)
        else []
    )


def kind_of(when: dict) -> str:
    """How a rule is raised: "new" for each thing that joins a list, "soon"
    for each item whose time comes near, "changes" for each change of the
    value, "once" for when the condition becomes so."""
    if "at" in when:
        return "clock"
    if when.get("new"):
        return "new"
    if when.get("within_minutes"):
        return "soon"
    return "changes" if when.get("changes") else "once"


def value_at(when: dict, data: object) -> object:
    """The part of a source's data a rule looks at."""
    if when.get("select"):
        try:
            return jmespath.search(when["select"], data)
        except JMESPathError:
            return None
    value = data
    for key in str(when.get("path", "")).split("."):
        if not key:
            continue
        if isinstance(value, list):
            value = value[int(key)] if key.isdigit() and int(key) < len(value) else None
        else:
            value = value.get(key) if isinstance(value, dict) else None
    return value


def is_so(when: dict, value: object) -> bool:
    """Whether the condition holds: as a tab's `when` is judged on the display."""
    try:
        if "is" in when:
            return str(value) == str(when["is"])
        if "is_not" in when:
            return value is not None and str(value) != str(when["is_not"])
        if "above" in when:
            return float(value) > when["above"]
        if "below" in when:
            return float(value) < when["below"]
    except (TypeError, ValueError):
        return False
    return value not in (None, False, "", [], {})


def moment(value: object) -> float | None:
    """A time as written in a source's data, as seconds; None for a day with
    no time of day, or anything that is not a time."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value / 1000 if value > 1e11 else float(value)
    if not isinstance(value, str) or "T" not in value:
        return None
    try:
        return datetime.fromisoformat(value).astimezone().timestamp()
    except ValueError:
        return None


def item_key(when: dict, item: object) -> str:
    named = item.get(when["key"]) if isinstance(item, dict) and when.get("key") else None
    return str(named) if named is not None else json.dumps(item, sort_keys=True, default=str)[:400]


def spoken(alert: dict, facts: object, value: object, label: str = "", more: int = 0) -> str:
    """The line a display shows: the rule's `say` with its {fields} filled, or
    its title. What fills it is text from outside, to be shown and no more."""
    known = {"source": label, **(facts if isinstance(facts, dict) else {})}

    def fill(match: re.Match) -> str:
        name = match.group(1)
        found = value if name == "value" else known.get(name)
        if isinstance(found, float):
            found = round(found, 1)
        return "" if isinstance(found, (dict, list)) or found is None else str(found)

    text = FIELD.sub(fill, alert.get("say") or alert["title"]).strip() or alert["title"]
    text = " ".join(text.split())[:MAX_TEXT]
    return f"{text} (and {more} more)" if more else text


@dataclass
class Standing:
    """What is remembered of one rule on one source between looks."""

    so: bool | None = None
    last: str | None = None
    known: collections.OrderedDict = field(default_factory=collections.OrderedDict)
    learned: bool = False
    raised_at: float = 0.0


def judge(
    alert: dict, data: object, standing: Standing, now: float, fresh: bool, label: str = ""
) -> dict | None:
    """Look at a source's data for one rule. Returns what to say if the alert
    is to be raised now, and keeps `standing` up to date either way. `fresh`
    is for the first look after the server starts, which raises nothing."""
    when = alert["when"]
    kind = kind_of(when)
    value = value_at(when, data) if kind != "clock" else None
    said = None
    if kind == "clock":
        at = datetime.fromtimestamp(now)
        data = {"time": at.strftime("%-I:%M %p"), "day": at.strftime("%A")}
        so = clock_so(when, now)
        before = standing.so if standing.so is not None else fresh
        standing.so = so
        if so and not before:
            said = {"text": spoken(alert, data, data["time"], label)}
    elif kind == "once":
        so = is_so(when, value)
        before = standing.so if standing.so is not None else fresh
        standing.so = so
        if so and not before:
            said = {"text": spoken(alert, data, value, label)}
    elif kind == "changes":
        text = json.dumps(value, sort_keys=True, default=str)[:2000]
        empty = value in (None, "", [], {})
        if not empty:
            if standing.last not in (None, text):
                said = {"text": spoken(alert, data, value, label)}
            standing.last = text
    else:
        items = value if isinstance(value, list) else []
        if kind == "soon":
            ahead = when["within_minutes"] * 60
            times = [
                (item, moment(item.get(when["time"]))) for item in items if isinstance(item, dict)
            ]
            items = [item for item, at in times if at is not None and 0 <= at - now <= ahead]
        keys = [(item_key(when, item), item) for item in items]
        arrived = [item for key, item in keys if key not in standing.known]
        for key, _item in keys:
            standing.known[key] = True
            standing.known.move_to_end(key)
        while len(standing.known) > KNOWN_KEPT:
            standing.known.popitem(last=False)
        # A list is learned before anything in it counts as new. Things whose
        # time has come near are news whenever they are first seen.
        if arrived and (standing.learned or kind == "soon") and not fresh:
            first = arrived[0]
            said = {"text": spoken(alert, first, first, label, len(arrived) - 1)}
        standing.learned = True
    if said is None:
        return None
    rest = alert.get("rest_minutes", REST_MINUTES if kind in ("once", "clock") else 0) * 60
    if now - standing.raised_at < rest:
        return None
    standing.raised_at = now
    return said


class Alerts:
    """Watches the sources that the layouts' alerts name, and tells the
    displays when one is raised."""

    def __init__(
        self,
        directory: Path,
        read: Callable[[str], Awaitable[dict]],
        sources: Callable[[], dict],
        tell: Callable[[dict | None], Awaitable[None]],
    ) -> None:
        self.directory = directory
        self.read = read
        self.sources = sources
        # Called with the alert just raised, or None when only the list of
        # those still open has changed.
        self.tell = tell
        self.standings: dict[tuple[str, str, str, str], Standing] = {}
        # Raised and not yet looked at, by (dashboard, id, source).
        self.open: dict[tuple[str, str, str], dict] = {}
        self.recent: collections.deque[dict] = collections.deque(maxlen=RECENT_KEPT)
        # Why a rule cannot be watched, by "dashboard/id".
        self.problems: dict[str, str] = {}
        self.layouts: dict[str, tuple[int, list[dict], str]] = {}
        self.looked = False
        self.remember()

    def remember(self) -> None:
        """Take up what the last run of the server knew: what each rule had
        already seen, which alerts were still open and the ones raised lately.
        Without it a restart forgets a mark nobody has looked at yet, and has
        to learn every list again before anything in it can count as new."""
        before = state.recall("alerts", within=OPEN_SECONDS)
        if isinstance(before, dict):
            with contextlib.suppress(KeyError, TypeError, ValueError):
                for key, kept in before["standings"]:
                    self.standings[tuple(key)] = Standing(
                        so=kept["so"],
                        last=kept["last"],
                        known=collections.OrderedDict.fromkeys(kept["known"][-KNOWN_KEPT:], True),
                        learned=kept["learned"],
                        raised_at=kept["raised_at"],
                    )
                for spot, alert in before["open"]:
                    self.open[tuple(spot)] = alert
                self.recent.extend(before["recent"])
        state.keep("alerts", self.kept)

    def kept(self) -> dict:
        return {
            "standings": [
                [
                    list(key),
                    {
                        "so": one.so,
                        "last": one.last,
                        "known": list(one.known),
                        "learned": one.learned,
                        "raised_at": one.raised_at,
                    },
                ]
                for key, one in self.standings.items()
            ],
            "open": [[list(spot), alert] for spot, alert in self.open.items()],
            "recent": list(self.recent),
        }

    # -- the settings a person changes from a display --

    def paused(self) -> bool:
        try:
            saved = json.loads((self.directory / SETTINGS_FILE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        return isinstance(saved, dict) and saved.get("paused") is True

    def pause(self, paused: bool) -> None:
        scratch = self.directory / f"{SETTINGS_FILE}.tmp"
        scratch.write_text(json.dumps({"paused": bool(paused)}) + "\n", encoding="utf-8")
        scratch.replace(self.directory / SETTINGS_FILE)

    # -- the rules --

    def rules(self) -> list[dict]:
        """Every alert in every layout, as {dashboard, dashboard_title, alert}."""
        found = []
        kept = {}
        for path in sorted(self.directory.glob("*.json")):
            # Not a layout: what a layout's widgets keep (see dashboards.py).
            if path.name.startswith(".") or path.name.endswith(".local.json"):
                continue
            stamp = path.stat().st_mtime_ns
            held = self.layouts.get(path.stem)
            if held is None or held[0] != stamp:
                held = (stamp, *self.read_layout(path))
            kept[path.stem] = held
            found += [
                {"dashboard": path.stem, "dashboard_title": held[2], "alert": alert}
                for alert in held[1]
            ]
        self.layouts = kept
        return found

    def read_layout(self, path: Path) -> tuple[list[dict], str]:
        try:
            layout = json.loads(path.read_text(encoding="utf-8"))
            tabs = [
                tab.get("title") if isinstance(tab, dict) else tab for tab in layout.get("tabs", [])
            ]
            check_alerts(layout, tabs)
        except (OSError, ValueError, AttributeError, TypeError):
            return [], path.stem
        title = layout.get("title") if isinstance(layout.get("title"), str) else ""
        return layout.get("alerts", []), title or path.stem

    def describe(self) -> dict:
        """Everything a display's list of alerts shows."""
        return {
            "paused": self.paused(),
            "alerts": [
                {
                    "dashboard": rule["dashboard"],
                    "dashboard_title": rule["dashboard_title"],
                    "id": rule["alert"]["id"],
                    "title": rule["alert"]["title"],
                    "do": rule["alert"].get("do", "mark"),
                    "problem": self.problems.get(f"{rule['dashboard']}/{rule['alert']['id']}"),
                }
                for rule in self.rules()
            ],
            "open": self.opened(),
            "recent": list(self.recent)[::-1],
        }

    def opened(self) -> list[dict]:
        return sorted(self.open.values(), key=lambda alert: alert["at"])

    def find(self, dashboard: str, name: str) -> dict | None:
        for rule in self.rules():
            if rule["dashboard"] == dashboard and rule["alert"]["id"] == name:
                return rule
        return None

    # -- looking --

    async def run(self) -> None:
        while True:
            try:
                await self.look()
            except Exception as error:  # noqa: BLE001 - one bad look must not end the watch
                self.problems["alerts"] = f"{type(error).__name__}: {error}"
            await asyncio.sleep(LOOK_SECONDS)

    async def gather(self, names: set[str]) -> dict[str, object]:
        """The data now held for each source named; a source that cannot be
        read is left out and said so in `problems` by the caller."""
        loaded = self.sources()
        wanted = sorted(name for name in names if name in loaded)
        replies = await asyncio.gather(
            *(self.read(name) for name in wanted), return_exceptions=True
        )
        return {
            name: reply["data"]
            for name, reply in zip(wanted, replies, strict=True)
            if isinstance(reply, dict)
        }

    def label(self, name: str) -> str:
        source = self.sources().get(name)
        return source.label if source is not None else name

    def watchable(self, name: str) -> str | None:
        """Why a source cannot be watched, or None if it can."""
        source = self.sources().get(name)
        if source is None:
            return f"source '{name}' is not loaded"
        if source.options.get("persist"):
            # Watching would fetch it day and night, and it charges per request.
            return f"source '{name}' is fetched only when asked for, so it cannot be watched"
        return None

    async def look(self) -> None:
        """Judge every rule against what its sources now hold."""
        rules = [rule for rule in self.rules() if rule["alert"].get("do", "mark") != "off"]
        problems = {}
        names = set()
        for rule in rules:
            for name in source_names(rule["alert"]["when"]):
                why = self.watchable(name)
                if why:
                    problems[f"{rule['dashboard']}/{rule['alert']['id']}"] = why
                else:
                    names.add(name)
        data = await self.gather(names)
        # A rule that goes by the clock has no source: it is judged on the time.
        data[CLOCK] = None
        now = time.time()
        paused = self.paused()
        fresh = not self.looked
        raised = []
        live = set()
        changed = False
        for rule in rules:
            alert, dashboard = rule["alert"], rule["dashboard"]
            shape = json.dumps(alert["when"], sort_keys=True)
            for name in source_names(alert["when"]) or [CLOCK] * ("at" in alert["when"]):
                if name not in data:
                    live.update(
                        key for key in self.standings if key[:2] == (dashboard, alert["id"])
                    )
                    continue
                key = (dashboard, alert["id"], name, shape)
                live.add(key)
                standing = self.standings.setdefault(key, Standing())
                said = judge(alert, data[name], standing, now, fresh, self.label(name))
                spot = (dashboard, alert["id"], name)
                # Something that stopped being so is no longer worth a mark.
                if standing.so is False and spot in self.open:
                    del self.open[spot]
                    changed = True
                if said and not paused:
                    raised.append((spot, self.record(rule, said["text"], now)))
        self.standings = {key: one for key, one in self.standings.items() if key in live}
        known = {(rule["dashboard"], rule["alert"]["id"]) for rule in rules}
        for spot, alert in list(self.open.items()):
            if spot[:2] not in known or now - alert["at"] > OPEN_SECONDS:
                del self.open[spot]
                changed = True
        self.problems = problems
        self.looked = True
        for spot, alert in raised:
            self.open[spot] = alert
            self.recent.append(alert)
            await self.tell(alert)
        if changed and not raised:
            await self.tell(None)

    def record(self, rule: dict, text: str, now: float) -> dict:
        alert = rule["alert"]
        return {
            "dashboard": rule["dashboard"],
            "dashboard_title": rule["dashboard_title"],
            "id": alert["id"],
            "title": alert["title"],
            "text": text,
            "do": alert.get("do", "mark"),
            "widget": alert.get("widget"),
            "tab": alert.get("tab"),
            "at": now,
        }

    async def seen(self, dashboard: str) -> None:
        """A person is looking at this dashboard: its alerts are no longer open."""
        spots = [spot for spot in self.open if spot[0] == dashboard]
        for spot in spots:
            del self.open[spot]
        if spots:
            await self.tell(None)

    async def try_out(self, dashboard: str, name: str, show: bool) -> dict:
        """How a rule stands right now, for whoever is writing it: what it
        reads from each source, whether that is so, and the line it would
        show. With `show`, the displays are sent it as if it had been raised."""
        rule = self.find(dashboard, name)
        if rule is None:
            raise KeyError(name)
        alert = rule["alert"]
        when = alert["when"]
        kind = kind_of(when)
        names = source_names(when)
        data = await self.gather(set(names))
        readings = []
        sample = None
        if kind == "clock":
            at = datetime.now()
            facts = {"time": at.strftime("%-I:%M %p"), "day": at.strftime("%A")}
            sample = spoken(alert, facts, facts["time"])
            readings.append(
                {
                    "clock": f"{when['at']} on {', '.join(days_of(when))}",
                    "so_now": clock_so(when, time.time()),
                    "would_say": sample,
                }
            )
        for source in names:
            why = self.watchable(source)
            if why or source not in data:
                readings.append({"source": source, "problem": why or "it has no data just now"})
                continue
            value = value_at(when, data[source])
            reading = {"source": source, "reads": json.dumps(value, default=str)[:300]}
            facts = data[source]
            if kind == "once":
                reading["so_now"] = is_so(when, value)
            elif kind != "changes":
                items = value if isinstance(value, list) else None
                reading["items"] = len(items) if items is not None else "not a list"
                # With nothing in the list there is nothing to fill the line from.
                facts = value = items[0] if items else None
            if facts is not None:
                reading["would_say"] = spoken(alert, facts, value, self.label(source))
                sample = sample or reading["would_say"]
            readings.append(reading)
        line = sample or alert["title"]
        if show:
            sample = self.record(rule, line, time.time())
            if sample["do"] == "off":
                sample["do"] = "banner"
            await self.tell({**sample, "sample": True})
        return {"raised": kind, "do": alert.get("do", "mark"), "sources": readings, "shown": show}
