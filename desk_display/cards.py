"""A card beside what Clank says: a picture, some facts, steps to follow or a
few numbers side by side, for what is better seen than heard.

He makes one by calling `show_card`. It is read from the call itself as it goes
by and sent to the display with his reply, so it needs no route of its own.
What is in it may have come from outside, so it is only ever plain words, cut
to size here, and the display makes its elements itself.
"""

MAX_ROWS = 12
MAX_STEPS = 24
MAX_BARS = 14
SHORT = 60
LONG = 400


def words(value: object, limit: int) -> str:
    text = " ".join(str(value if value is not None else "").split())
    return text if len(text) <= limit else text[: limit - 3].rstrip() + "..."


def card_from(given: dict) -> dict | None:
    """A card fit to send to a display, or None if there is nothing in it."""
    rows = given.get("facts") if isinstance(given.get("facts"), dict) else {}
    bars = given.get("bars") if isinstance(given.get("bars"), dict) else {}
    steps = given.get("steps") if isinstance(given.get("steps"), list) else []
    card = {
        "title": words(given.get("title"), 90),
        "about": words(given.get("subtitle"), 140),
        "article": words(given.get("article"), 120).replace("|", " "),
        "facts": [
            [words(name, SHORT), words(value, 160)] for name, value in list(rows.items())[:MAX_ROWS]
        ],
        "steps": [words(step, LONG) for step in steps[:MAX_STEPS] if words(step, LONG)],
        "bars": [
            [words(name, SHORT), float(value)]
            for name, value in list(bars.items())[:MAX_BARS]
            if isinstance(value, (int, float)) and not isinstance(value, bool)
        ],
        "unit": words(given.get("unit"), 12),
    }
    card = {name: value for name, value in card.items() if value}
    return card if card.keys() & {"article", "facts", "steps", "bars"} else None
