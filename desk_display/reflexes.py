"""Requests so plain that nothing needs thinking through.

"Pause", "next song", "set a timer for ten minutes", "show the sports
dashboard", "scroll down", "go back", "what time is it", or a sum (sums.py):
each is recognised here from the words alone and done by the server at once,
with no call to Claude, which takes seconds even for these. Only a request that
is one of these and nothing more is taken; anything with another word in it
goes to Claude as before.

This module only reads the words. What a reflex does is in server.py.
"""

import re
from dataclasses import dataclass, field
from datetime import datetime

from desk_display import sums

# His name at the start, as speech-to-text writes it ("Hey Clank", "Hey Clark,").
NAME = re.compile(r"^(?:(?:h[ae]y|hi|ok|okay)[\s,.!]+[ckgqfpb]l\w+|clank)[\s,.!?]+", re.IGNORECASE)
POLITE_START = re.compile(r"^(?:please|can you|could you|would you|will you)\s+")
POLITE_END = re.compile(r"\s+(?:please|for me|thanks|thank you)$")

UNITS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13,
    "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18,
    "nineteen": 19, "a": 1, "an": 1,
}  # fmt: skip
TENS = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}  # fmt: skip
NUMBER = r"(?:\d+(?:\.\d+)?|[a-z]+(?:[ -][a-z]+)?)"
SECONDS_IN = {"second": 1, "sec": 1, "minute": 60, "min": 60, "hour": 3600, "hr": 3600}
LENGTH_PART = re.compile(rf"({NUMBER}) (second|sec|minute|min|hour|hr)s?")
MAX_TIMER_SECONDS = 24 * 3600

ORDINALS = [
    "", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth",
    "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
    "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth",
]  # fmt: skip


# Words that say a request is more than one plain thing, or names a time of its own.
NOT_A_LABEL = re.compile(
    r"^(?:a|an|the|my|new|another)$|\b(?:and|then|tomorrow|today|tonight|every|again|also|minutes?|hours?|seconds?|at \d+)\b"
)
# A reminder is read by the person it is for: "call my mom" becomes "call your mom".
MINE = re.compile(r"\b(?:my|i|me)\b")


# What a reflex answers when there is nothing to do and nothing to say.
NOTHING = ""
# Shown and not spoken: what was asked for can be seen or heard to have happened.
DONE = "Done"


@dataclass(frozen=True)
class Reflex:
    """One plain request: what kind it is, and whatever it names."""

    kind: str
    given: dict = field(default_factory=dict)


def number(words: str) -> float | None:
    """A number written as digits or in words up to ninety-nine."""
    words = words.strip()
    if re.fullmatch(r"\d+(\.\d+)?", words):
        return float(words)
    parts = words.replace("-", " ").split()
    if len(parts) == 1 and parts[0] in UNITS:
        return float(UNITS[parts[0]])
    if parts and parts[0] in TENS and len(parts) <= 2:
        ones = UNITS.get(parts[1], -1) if len(parts) == 2 else 0
        if 0 <= ones <= 9 and (len(parts) == 1 or parts[1] not in ("a", "an")):
            return float(TENS[parts[0]] + ones)
    return None


def length(words: str) -> float | None:
    """A length of time in seconds: "10 minutes", "an hour and a half",
    "half an hour", "1 hour 30 minutes", "ninety seconds"."""
    words = words.strip().replace("-", " ")
    if words in ("half an hour", "a half hour", "half hour"):
        return 1800.0
    half = re.fullmatch(
        rf"({NUMBER}) (and a half )?(second|sec|minute|min|hour|hr)s?( and a half)?", words
    )
    if half and (half.group(2) or half.group(4)):
        whole = number(half.group(1))
        return None if whole is None else (whole + 0.5) * SECONDS_IN[half.group(3)]
    total, rest = 0.0, words
    while rest:
        part = LENGTH_PART.match(rest)
        if not part:
            return None
        amount = number(part.group(1))
        if amount is None:
            return None
        total += amount * SECONDS_IN[part.group(2)]
        rest = re.sub(r"^(?: and|,)? ?", "", rest[part.end() :])
    return total if 0 < total <= MAX_TIMER_SECONDS else None


def say_length(seconds: float) -> str:
    """A length of time as Clank would say it: "ten minutes", "an hour and
    thirty minutes"."""
    seconds = round(seconds)
    parts = []
    for size, name in ((3600, "hour"), (60, "minute"), (1, "second")):
        count, seconds = divmod(seconds, size)
        if count:
            parts.append(f"{say_number(count)} {name}{'' if count == 1 else 's'}")
    return " and ".join(parts) if len(parts) <= 2 else f"{parts[0]}, {parts[1]} and {parts[2]}"


def say_count(seconds: float) -> str:
    """What a stopwatch reads, in words, with tenths while it is short."""
    if seconds < 60:
        whole, tenths = divmod(round(seconds * 10), 10)
        point = f" point {say_number(tenths)}" if tenths else ""
        return f"{say_number(whole)}{point} second{'' if (whole, tenths) == (1, 0) else 's'}"
    return say_length(seconds)


def say_number(value: int) -> str:
    """A whole number below a hundred in words, as his voice reads best."""
    if not 0 <= value < 100:
        return str(value)
    ones = {amount: word for word, amount in UNITS.items() if word not in ("a", "an")}
    if value < 20:
        return ones[value]
    tens = {amount: word for word, amount in TENS.items()}
    return tens[value - value % 10] + (f"-{ones[value % 10]}" if value % 10 else "")


def say_time(now: datetime) -> str:
    """The time of day in words: "eight fifty-seven in the evening"."""
    hour = now.hour % 12 or 12
    if now.minute == 0:
        minutes = " o'clock"
    elif now.minute < 10:
        minutes = f" oh {say_number(now.minute)}"
    else:
        minutes = f" {say_number(now.minute)}"
    part = (
        "at night" if now.hour < 5 or now.hour >= 21
        else "in the morning" if now.hour < 12
        else "in the afternoon" if now.hour < 17
        else "in the evening"
    )  # fmt: skip
    return f"{say_number(hour)}{minutes} {part}"


def say_date(now: datetime) -> str:
    """The date in words: "Sunday, December sixth"."""
    day = now.day
    if day <= 20:
        which = ORDINALS[day]
    elif day % 10 == 0:
        which = "thirtieth"
    else:
        which = f"{'twenty' if day < 30 else 'thirty'}-{ORDINALS[day % 10]}"
    return f"{now:%A}, {now:%B} {which}"


def plain(heard: str) -> str:
    """The words in lower case with his name, the punctuation and the
    courtesies taken off, so that one way of saying a thing reads as another."""
    words = NAME.sub("", heard.strip())
    words = re.sub(r"[^\w\s:.'%-]", " ", words.lower())
    words = re.sub(r"(?<!\d)\.|\.(?!\d)", " ", words)
    words = " ".join(words.replace("'s ", " is ").replace("’s ", " is ").split())
    for _ in range(2):
        words = POLITE_END.sub("", POLITE_START.sub("", words))
    return words


# "Zoom in", "zoom in a bit more on the graph": whatever is on screen.
ON_GRAPH = r"(?: (?:a (?:bit|little)(?: more)?|more|again|further|some more|closer|on (?:it|that|this|(?:the|this|that) (?:graph|chart|map|picture))))*"
MUSIC = r"(?: the| my)?(?: music| song| track| spotify| playback)"
PATTERNS: list[tuple[str, re.Pattern]] = [
    (kind, re.compile(pattern))
    for kind, pattern in [
        ("nothing", r"never ?mind|forget it|nothing|cancel that"),
        ("stop", r"stop|be quiet|quiet|shush|that is enough|stop it"),
        ("pause", rf"(?:pause|stop){MUSIC}?|pause it"),
        ("resume", rf"(?:resume|unpause|continue|play|keep playing){MUSIC}?|play it|play again"),
        ("next", r"(?:next|skip)(?: this| the| that)?(?: song| track| one)?|skip it|play the next (?:song|track|one)"),
        ("previous", r"(?:previous|last) (?:song|track)|(?:go back|play the (?:previous|last)) (?:a |one )?(?:song|track)|go back a (?:song|track)"),
        ("volume_up", r"(?:turn (?:it|the (?:volume|music)) up|(?:turn )?(?:the )?volume up|turn up the (?:volume|music)|louder|make it louder)(?: a (?:bit|little))?"),
        ("volume_down", r"(?:turn (?:it|the (?:volume|music)) down|(?:turn )?(?:the )?volume down|turn down the (?:volume|music)|quieter|make it quieter|lower the volume)(?: a (?:bit|little))?"),
        ("volume", rf"(?:set |turn |put )?(?:the )?volume (?:to |at )?(?P<percent>{NUMBER})(?: ?%| percent)?"),
        ("stopwatch_start", r"(?:start|run|begin|resume|continue)(?: a| the| my)? stop ?watch|start timing"),
        ("stopwatch_stop", r"(?:stop|pause)(?: the| my)? stop ?watch|stop timing"),
        ("stopwatch_reset", r"(?:reset|clear|cancel|close)(?: the| my)? stop ?watch"),
        ("stopwatch_lap", r"lap|(?:mark |take )?(?:a |another )?lap(?: time)?|split"),
        ("stopwatch_read", r"(?:what (?:is|does) (?:on )?the stop ?watch(?: at| say| on)?|(?:check|read) the stop ?watch|how long (?:is|has it been)(?: on)? the stop ?watch(?: been running)?)"),
        ("reminder", r"remind me in (?P<length>.+?) (?:to|that|about) (?P<label>.+)"),
        ("reminder", r"remind me (?:to|that|about) (?P<label>.+) in (?P<length>[^,]+)"),
        ("timer_add", r"(?:add|put) (?:another )?(?P<length>.+?) (?:to|on)(?: the| my)?(?: (?P<label>[\w' -]+?))? timer"),
        ("timer", r"(?:set|start|give me|put on) (?:a |the |an )?timer (?:for|of) (?P<length>.+?) (?:for (?:the |my )?|called |named )(?P<label>[a-z' -]+)"),
        ("timer", r"(?:set|start|give me|put on) (?:a |an )?(?P<length>.+?)[ -]timer (?:for (?:the |my )?|called |named )(?P<label>[a-z' -]+)"),
        ("timer", r"(?:set|start|give me|put on) (?:a |an )?timer (?:called |named )(?P<label>[a-z' -]+?) for (?P<length>.+)"),
        ("timer", r"(?:set|start|give me|put on) (?:a |an |the )?(?P<label>[a-z' -]+?) timer (?:for|of) (?P<length>.+)"),
        ("timer", r"(?:set|start|give me|put on) (?:a |the |an |another )?timer (?:for|of) (?P<length>.+)"),
        ("timer", r"(?:set|start|give me|put on) (?:a |an )?(?P<length>.+?)[ -]timer"),
        ("timer", r"timer (?:for|of) (?P<length>.+)"),
        ("timer", r"(?P<length>.+?)[ -]timer"),
        ("timer_left", r"how (?:long|much time)(?: is)?(?: left| remaining)?(?: on| in)?(?: the| my)? timer(?: left| have| have left)?|how (?:long|much time) is left|check the timer"),
        ("timer_left", r"how (?:long|much time) is left on (?:the |my )?(?P<label>[\w' -]+?) timer"),
        ("timer_cancel", r"(?:cancel|stop|clear|delete|remove|end)(?: the| my)? timer"),
        ("timer_cancel", r"(?:cancel|clear|delete|remove|end) (?:the |my )?(?P<label>[a-z' -]+?) timer"),
        ("alarm_stop", r"(?:stop|silence|turn off|dismiss|quiet)(?: the| my| that)? (?:alarm|timer|ringing|noise)|alarm off"),
        ("seen", r"(?:i am |it is )?done|got it|(?:i )?did it"),
        ("snooze", r"snooze(?: (?:it|the alarm))?(?: for (?P<length>.+))?"),
        ("time", r"what time is it(?: now| right now)?|what is the time|what is the time now|tell me the time|do you have the time"),
        ("date", r"what is (?:the|today is) date(?: today)?|what day is it(?: today)?|what is today|what day is today"),
        ("repeat", r"(?:say|repeat) (?:that|it)(?: again)?(?: one more time)?|say again|come again|repeat yourself|what did you (?:just )?say|what was that|one more time|i did(?: not|n't) (?:hear|catch) (?:that|you)"),
        ("zoom_whole", r"zoom (?:all the way |back |right )?out(?: all the way| fully| completely)|zoom (?:all the way|right) out|(?:reset|undo|cancel|clear)(?: the| that)? zoom|un ?zoom|show(?: me)? (?:the |all of the )?(?:whole|full|entire) (?:graph|chart|thing)|show(?: me)? all of (?:it|the graph|the chart)"),
        ("zoom_in", rf"zoom(?: back)? in{ON_GRAPH}|(?:get |go |move |zoom )?(?:in )?closer{ON_GRAPH}|zoom"),
        ("zoom_out", rf"zoom(?: back)? out{ON_GRAPH}"),
        ("hand_scroll", r"(?:scroll|page)(?: (?:the page|it|that|this))?(?: (?:further|back|all the way))?(?: (?P<way>up|down|left|right))?(?: a (?:bit|little)(?: more)?| (?:some )?more| further| again)*|keep scrolling"),
        ("hand_scroll", r"(?:scroll |go |take me )?(?:all the way )?(?:back )?to the (?:very )?(?P<way>top|bottom|end)(?: of (?:the page|it|that|this|the list))?"),
        ("hand_back", r"(?:go )?back(?: (?:one|again))?|go back to (?:that|the last page)|take me back"),
        ("hand_close", r"close (?:it|that|this|(?:the |that |this )?(?:widget|page|window|pop ?up))|(?:go |take me )?back to the dashboard|minimi[sz]e(?: (?:it|that|this))?|(?:exit|leave|close) full ?screen|show(?: me)? the whole dashboard"),
        ("hand_tab", r"(?:go to |show(?: me)? |open )?(?:the )?(?P<way>next|previous) tab"),
        ("hand_press", r"(?:tap|press|click|select|hit)(?: on)?(?: the)? (?P<way>.+?)(?: button)?"),
        ("hand_open", r"(?:expand|maximi[sz]e|enlarge|blow up)(?: the| my)? (?P<way>.+?)(?: widget)?|(?:make|put)(?: the| my)? (?P<way2>.+?)(?: widget)? (?:full ?screen|(?:on|fill) the (?:full|whole) screen)"),
        ("home", r"go home|go back home|home screen|show (?:me )?the home (?:screen|dashboard)"),
        ("next_dashboard", r"(?:go to the |show (?:me )?the )?next (?:dashboard|page|screen|one)"),
        ("previous_dashboard", r"(?:go to the |show (?:me )?the |go back to the )?(?:previous|last) (?:dashboard|page|screen)|go back a (?:dashboard|page|screen)"),
        ("show", r"(?:show(?: me)?|go to|switch to|bring up|put up|pull up|display|open(?: up)?)(?: the| my)? (?P<dashboard>.+?)(?: dashboard| page| screen| board)?"),
        ("show", r"(?P<dashboard>.+?) (?:dashboard|board)"),
    ]
]  # fmt: skip


def read(heard: str) -> Reflex | None:
    """The plain request these words are, if they are one and nothing else."""
    words = plain(heard)
    if not words or len(words) > 80:
        return None
    if known := sums.answer(
        POLITE_START.sub("", NAME.sub("", heard.strip()).lower()), datetime.now()
    ):
        return Reflex("answer", {"text": known})
    for kind, pattern in PATTERNS:
        found = pattern.fullmatch(words)
        if not found:
            continue
        given = {name: value for name, value in found.groupdict().items() if value}
        if kind.startswith("zoom_"):
            return Reflex("zoom", {"do": kind.removeprefix("zoom_")})
        if kind.startswith("hand_"):
            # Something to do on the dashboard in view (client/hands.js).
            way = given.get("way") or given.get("way2") or ""
            do = kind.removeprefix("hand_")
            if do == "scroll":
                way = {"end": "bottom"}.get(way, way) or "down"
            if way in ("it", "that", "this", "one", "that one", "this one"):
                # Which is a question of what is on screen: Claude's.
                continue
            return Reflex("hand", {"do": do, "words": way})
        if kind.startswith("stopwatch_"):
            return Reflex("stopwatch", {"do": kind.removeprefix("stopwatch_")})
        if kind in ("timer", "snooze", "reminder", "timer_add") and "length" in given:
            seconds = length(given.pop("length"))
            if seconds is None:
                # A length not understood: Claude's.
                continue
            given["seconds"] = seconds
        elif kind == "timer":
            continue
        if "label" in given:
            label = given["label"].strip()
            if NOT_A_LABEL.search(label) or len(label) > 60:
                # More to it than a name ("remind me in an hour to do this and
                # tomorrow to do that"): Claude's.
                continue
            if kind == "reminder":
                label = MINE.sub(
                    lambda word: {"my": "your", "i": "you", "me": "you"}[word[0]], label
                )
            given["label"] = label[:1].upper() + label[1:]
        if kind == "volume":
            percent = number(given["percent"].removesuffix(" percent"))
            if percent is None or not 0 <= percent <= 100:
                continue
            given = {"percent": round(percent)}
        return Reflex(kind, given)
    return None
