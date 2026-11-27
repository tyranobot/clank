"""Groups of dashboards locked with a PIN.

A person sets one four-digit PIN, under [locks] in config.local.toml, and
can then lock any group of dashboards from a display by entering it. A locked
group's dashboards belong to that group alone, and the server does not list
or serve them to a display until the PIN has been entered there. A display
that has entered it keeps the group open while it is being touched, for
OPEN_SECONDS after the last touch, and until it goes to another group.

Clank is kept out as well, because he answers to anyone in the room: his file
tools are denied these dashboards and his building tools refuse them. A
person lets him in for the length of one conversation by saying the
passphrase, also under [locks] in config.local.toml. The server listens for
it in what was heard and takes it out before Clank is given the words, so he
never learns it and cannot be talked into repeating it.

Which groups are locked, and what each holds, is kept in LOCKS_FILE under
the cache folder, which Clank can neither read nor write. The file can hold
no more groups than a person may make and no more names than there are
dashboards. Which displays have a group open, and how many wrong PINs have
been tried, are held in memory only, so a restart closes every group.

This keeps the dashboards from the people in the room and from Clank. It is
not a safe: whoever can read this computer's files can read the dashboards
and the PIN, and what a dashboard's sources fetch is not locked.
"""

import hmac
import json
import re
import time
from pathlib import Path

LOCKS_FILE = "locks.json"
PIN_DIGITS = 4
# A group stays open on a display this long after it was last touched there.
OPEN_SECONDS = 300
# Wrong PINs allowed in a row before a wait, and how the wait grows.
TRIES = 5
FIRST_WAIT_SECONDS = 30
LONGEST_WAIT_SECONDS = 3600
MAX_LOCKED_GROUPS = 12
MAX_MEMBERS = 200
MAX_OPEN = 200
MAX_PASSPHRASE = 80
MAX_PASSPHRASES = 8


def is_pin(pin: object) -> bool:
    return isinstance(pin, str) and len(pin) == PIN_DIGITS and pin.isascii() and pin.isdigit()


def passphrase_pattern(passphrases: object) -> re.Pattern | None:
    """What finds a passphrase in words heard or typed. Given one passphrase
    or a list of them, any of which will do (speech-to-text may write a word
    more than one way): its words, whole, in order, in either case, whatever
    punctuation fell between them. Not inside an abbreviation written with
    full stops, so that a passphrase of one letter is not found in "p.m."."""
    given = passphrases if isinstance(passphrases, (list, tuple)) else [passphrases]
    ways = []
    for passphrase in given[:MAX_PASSPHRASES]:
        words = re.findall(r"\w+", str(passphrase or "")[:MAX_PASSPHRASE])
        if words:
            ways.append(r"\W+".join(map(re.escape, words)))
    if not ways:
        return None
    # The longest first, so that one passphrase inside another is taken whole.
    ways.sort(key=len, reverse=True)
    return re.compile(r"(?<!\w\.)\b(?:" + "|".join(ways) + r")\b(?!\.\w)[.,!?;:]*", re.IGNORECASE)


class Locks:
    def __init__(self, path: Path, pin: object = "") -> None:
        self.path = path
        # Without a PIN nothing can be locked, and nothing locked can be opened.
        self.pin = pin if is_pin(pin) else ""
        # group -> {"dashboards": [names]}
        self.groups: dict[str, dict] = {}
        # (display, group) -> when it closes again
        self.opened: dict[tuple[str, str], float] = {}
        # Wrong PINs since the last wait, waits so far, and when the next
        # try is allowed; one count for every group and display.
        self.tries = {"missed": 0, "waits": 0, "until": 0.0}
        self.read()

    def read(self) -> None:
        try:
            found = json.loads(self.path.read_text(encoding="utf-8"))["groups"]
        except (OSError, ValueError, KeyError, TypeError):
            return
        for name, held in found.items() if isinstance(found, dict) else []:
            if (
                isinstance(held, dict)
                and isinstance(held.get("dashboards"), list)
                and len(self.groups) < MAX_LOCKED_GROUPS
            ):
                members = [one for one in held["dashboards"] if isinstance(one, str)]
                self.groups[name] = {"dashboards": members[:MAX_MEMBERS]}

    def write(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        scratch = self.path.with_suffix(".tmp")
        scratch.write_text(json.dumps({"groups": self.groups}, indent=2) + "\n", encoding="utf-8")
        scratch.replace(self.path)

    def locked_names(self) -> set[str]:
        """Every dashboard that is in a locked group."""
        return {name for held in self.groups.values() for name in held["dashboards"]}

    def is_open(self, display: str | None, group: str) -> bool:
        return display is not None and self.opened.get((display, group), 0) > time.time()

    def closed_to(self, display: str | None) -> set[str]:
        """The dashboards this display may not be shown just now."""
        return {
            name
            for group, held in self.groups.items()
            if not self.is_open(display, group)
            for name in held["dashboards"]
        }

    def lock(self, group: str, dashboards: list[str]) -> None:
        """Lock a group, with what it holds."""
        if group not in self.groups and len(self.groups) >= MAX_LOCKED_GROUPS:
            raise ValueError("There are too many locked groups")
        self.groups[group] = {"dashboards": []}
        self.set_members(group, dashboards)

    def set_members(self, group: str, dashboards: list[str]) -> None:
        """What a locked group holds. A dashboard is in one locked group only."""
        elsewhere = {
            name
            for other, held in self.groups.items()
            if other != group
            for name in held["dashboards"]
        }
        kept = [name for name in dict.fromkeys(dashboards) if name not in elsewhere]
        self.groups[group]["dashboards"] = kept[:MAX_MEMBERS]
        self.write()

    def remove(self, group: str) -> list[str]:
        """Take the lock off a group; what it held is returned."""
        held = self.groups.pop(group, None)
        self.write()
        for key in [key for key in self.opened if key[1] == group]:
            del self.opened[key]
        return held["dashboards"] if held else []

    def wait(self) -> int:
        """Seconds until the PIN may be tried again; 0 when it may be now."""
        return max(0, round(self.tries["until"] - time.time() + 0.5))

    def right_pin(self, pin: object) -> bool:
        """Whether this is the PIN. A caller checks `wait` first; after TRIES
        wrong ones there is a wait, twice as long each time, whichever
        display or group they were for."""
        if self.pin and is_pin(pin) and hmac.compare_digest(pin, self.pin):
            self.tries.update(missed=0, waits=0, until=0.0)
            return True
        self.tries["missed"] += 1
        if self.tries["missed"] >= TRIES:
            wait = min(FIRST_WAIT_SECONDS * 2 ** self.tries["waits"], LONGEST_WAIT_SECONDS)
            self.tries.update(missed=0, waits=self.tries["waits"] + 1, until=time.time() + wait)
        return False

    def try_open(self, display: str, group: str, pin: object) -> bool:
        """Open a group on a display if this is the PIN."""
        if not self.right_pin(pin):
            return False
        self.keep_open(display, group)
        return True

    def keep_open(self, display: str, group: str) -> None:
        self.expire()
        while len(self.opened) >= MAX_OPEN:
            del self.opened[min(self.opened, key=self.opened.get)]
        self.opened[(display, group)] = time.time() + OPEN_SECONDS

    def touched(self, display: str) -> None:
        """The display is still in use: what it has open stays open."""
        now = time.time()
        for key, until in self.opened.items():
            if key[0] == display and until > now:
                self.opened[key] = now + OPEN_SECONDS

    def close(self, display: str) -> bool:
        """Lock again everything this display had open."""
        keys = [key for key in self.opened if key[0] == display]
        for key in keys:
            del self.opened[key]
        return bool(keys)

    def expire(self) -> set[str]:
        """Forget what has been open too long; the displays that lost something."""
        now = time.time()
        late = [key for key, until in self.opened.items() if until <= now]
        for key in late:
            del self.opened[key]
        return {display for display, _group in late}
