"""What Clank remembers from one conversation to the next.

It is one small text file, a line to a thing worth knowing, which a person can
read and edit as easily as he can. This module is the one place it is changed
from by his tools and by the display, so that its limits hold.

He is shown it as each conversation begins, within a budget. A long line there
is cut short and never a line left out: the file used to be cut at so many
characters, and one long line in the middle hid everything below it from him.
"""

import re
import secrets
from datetime import date
from pathlib import Path

MAX_LINES = 80
MAX_LINE_CHARS = 1500
MAX_CHARS = 30_000
# However many lines there are, each is shown at least this much of.
LEAST_SHOWN = 60
CUT = " ... (more: recall it)"
HEADING = "# Clank's notes\n"
# What looks like a secret is not written down.
SECRET = re.compile(
    r"\b(?:password|passcode|passphrase|pin|api key|secret|token|cvv|social security)\b"
    r"[^.]{0,30}?(?:\bis\b|:|=)\s*\S+|\b(?:\d[ -]?){13,19}\b",
    re.IGNORECASE,
)


class MemoryProblem(ValueError):
    """Something could not be remembered or forgotten; fit to say aloud."""


def lines_of(text: str) -> list[str]:
    """What is remembered, a thing to an entry. A line that is not a bullet
    belongs to the one above it."""
    found: list[str] = []
    for line in text.splitlines():
        line = line.rstrip()
        if not line.strip() or line.startswith("#"):
            continue
        if line.startswith(("- ", "* ")) or not found:
            found.append(line.lstrip("-* ").strip())
        else:
            found[-1] += " " + line.strip()
    return found


def shown(text: str, budget: int) -> str:
    """The file as he is shown it: every line, the longest cut until the whole
    fits in `budget` characters."""
    lines = lines_of(text)
    if sum(len(line) + 3 for line in lines) > budget:
        low, high = LEAST_SHOWN, max(len(line) for line in lines)
        while low < high:
            middle = (low + high + 1) // 2
            size = sum(min(len(line), middle + len(CUT)) + 3 for line in lines)
            low, high = (middle, high) if size <= budget else (low, middle - 1)
        lines = [
            line if len(line) <= low + len(CUT) else line[:low].rstrip() + CUT for line in lines
        ]
    return "\n".join(f"- {line}" for line in lines)


def words_in(text: str) -> set[str]:
    return {word for word in re.findall(r"[a-z0-9]+", text.lower()) if len(word) > 2}


class Memory:
    def __init__(self, path: Path) -> None:
        self.path = path

    def read(self) -> list[str]:
        try:
            return lines_of(self.path.read_text(encoding="utf-8"))
        except OSError:
            return []

    def write(self, lines: list[str]) -> None:
        if len(lines) > MAX_LINES or sum(len(line) for line in lines) > MAX_CHARS:
            raise MemoryProblem("My memory is full. Something in it has to go first.")
        text = HEADING + "\n" + "".join(f"- {line}\n" for line in lines)
        # Written beside it and moved into place, so that it is never half there.
        beside = self.path.with_name(f".{self.path.name}.{secrets.token_hex(3)}")
        beside.write_text(text, encoding="utf-8")
        beside.replace(self.path)

    def tidy(self, text: str) -> str:
        text = " ".join(str(text).split()).lstrip("-* ").strip()
        if not text:
            raise MemoryProblem("There was nothing to remember.")
        if SECRET.search(text):
            raise MemoryProblem(
                "That looks like a password or a number to keep safe, so I do not write it down."
            )
        if len(text) > MAX_LINE_CHARS:
            raise MemoryProblem("That is too long to remember as one thing.")
        return text

    def remember(self, text: str) -> str:
        text = self.tidy(text)
        lines = self.read()
        if any(text.lower() == line.lower() for line in lines):
            return text
        if not re.search(r"\b20\d\d\b", text):
            text += f" (told {date.today():%Y-%m-%d})"
        self.write([*lines, text])
        return text

    def recall(self, about: str) -> list[str]:
        """The lines with these words in them, the best first; all of them
        for no words."""
        wanted = words_in(about)
        if not wanted:
            return self.read()
        scored = [(len(wanted & words_in(line)), line) for line in self.read()]
        return [line for score, line in sorted(scored, key=lambda one: -one[0]) if score]

    def one_with(self, words: str) -> str:
        """The single line that holds these exact words."""
        wanted = " ".join(words.lower().split())
        found = [line for line in self.read() if wanted and wanted in line.lower()]
        if not found:
            raise MemoryProblem("No line has those words. Recall it first and copy some of it.")
        if len(found) > 1:
            raise MemoryProblem(f"{len(found)} lines have those words. Give more of the one meant.")
        return found[0]

    def change(self, words: str, new: str) -> str:
        old, new = self.one_with(words), self.tidy(new)
        self.write([new if line == old else line for line in self.read()])
        return new

    def forget(self, words: str) -> str:
        old = self.one_with(words)
        self.write([line for line in self.read() if line != old])
        return old
