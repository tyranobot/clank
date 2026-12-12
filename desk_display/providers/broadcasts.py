"""Broadcasts to listen to: sound somebody streams on the internet, such as a
weather radio station or a fire department's dispatch channel, chosen by the
person and named in the config.

Options:
  stations   a list of tables, each
               id      a short name of your own (letters, digits, - and _)
               name    what it is called on the display
               about   a line saying what it is
               stream  where the sound comes from: the address of an MP3, AAC
                       or Ogg stream. {placeholders} are filled from
                       [variables], which is how an address that carries a
                       subscriber's key stays out of this file
               page    a web page for it, offered where there is no stream

The source's data is {stations: [{id, name, about, page, plays}]}: `plays` is
whether there is a stream to play. The stream's address is never served: a
display asks this server for the sound by the station's id
(/api/broadcast/<source>/<id>, see desk_display/radio.py), and the server
fetches it, from the public internet only.
"""

import re

from desk_display.providers.web import PLACEHOLDER, refresh_now
from desk_display.sources import FetchContext, Provider, Source, SourceError

STATION_ID = re.compile(r"[A-Za-z0-9_-]{1,40}")
MAX_STATIONS = 40
MAX_TEXT = 120
MAX_ADDRESS = 2000


def stations_of(source: Source) -> list[dict]:
    """The stations a source names, each a table with an id of the right shape."""
    listed = source.options.get("stations")
    if not isinstance(listed, list):
        raise SourceError("A broadcasts source needs a list of stations.")
    return [
        one
        for one in listed[:MAX_STATIONS]
        if isinstance(one, dict) and STATION_ID.fullmatch(str(one.get("id") or ""))
    ]


def stream_address(station: dict, variables: dict[str, object]) -> str | None:
    """Where a station's sound comes from, with its placeholders filled in:
    None if it has no stream, or one that waits on a variable not yet set."""
    stream = str(station.get("stream") or "").strip()
    if not stream:
        return None
    missing = [name for name in PLACEHOLDER.findall(stream) if not variables.get(name)]
    if missing:
        return None
    address = PLACEHOLDER.sub(lambda found: str(variables[found[1]]), stream)
    if len(address) > MAX_ADDRESS or not address.startswith(("http://", "https://")):
        return None
    return address


def web_page(value: object) -> str:
    page = str(value or "").strip()
    return page if page.startswith("https://") and len(page) <= MAX_ADDRESS else ""


def listing(source: Source, context: FetchContext, client_values: dict) -> str:
    """What the list depends on: the stations, and which of them can play."""
    return repr(
        [
            (one.get("id"), bool(stream_address(one, context.variables)))
            for one in stations_of(source)
        ]
    )


async def fetch_stations(source: Source, context: FetchContext, key: str) -> dict:
    return {
        "stations": [
            {
                "id": str(one["id"]),
                "name": " ".join(str(one.get("name") or one["id"]).split())[:MAX_TEXT],
                "about": " ".join(str(one.get("about") or "").split())[:MAX_TEXT],
                "page": web_page(one.get("page")),
                "plays": stream_address(one, context.variables) is not None,
            }
            for one in stations_of(source)
        ]
    }


BROADCASTS_PROVIDER = Provider(key=listing, fetch=fetch_stations, actions={"refresh": refresh_now})
