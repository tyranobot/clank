"""Spotify sources: what is playing on the person's account and the devices it
could play on, their playlists, or what they played lately, with actions to control it. The account
itself, and how it is signed in, is desk_display/spotify.py.

Options:
  what  "player" (what is playing, where, and every device awake; the
        default), "playlists" (the person's own and followed playlists) or
        "recent" (the songs played lately, newest first) or "liked" (the
        songs saved to Liked Songs, newest first)

Actions, each taking a JSON object:
  play      {} carries on; {uri} plays that; {query, kind} plays the best
            match (kind: track, album, artist or playlist; kind liked plays
            the person's Liked Songs). All take {device}:
            an id, or some of a device's name
  pause, next, previous
  transfer  {device, play}: move the music to another device
  volume    {percent}
  seek      {position_ms}
  shuffle   {on}
  repeat    {mode}: "off", "context" (the album or playlist) or "track"
  search    {query, kind}: up to ten matches, each with the uri play takes
"""

from desk_display import spotify
from desk_display.sources import FetchContext, Provider, Source


def what_to_fetch(source: Source, context: FetchContext, client_values: dict) -> str:
    return f"spotify:{source.options.get('what', 'player')}"


async def fetch(source: Source, context: FetchContext, key: str) -> dict:
    account = spotify.account()
    if source.options.get("what") == "playlists":
        return await account.playlists()
    if source.options.get("what") == "recent":
        return await account.recent()
    if source.options.get("what") == "liked":
        return await account.liked()
    return await account.player()


def whole(value: object, low: int, high: int) -> int:
    try:
        return min(max(int(float(value)), low), high)
    except (TypeError, ValueError):
        raise spotify.SpotifyError("That needs a number.") from None


async def play(source: Source, context: FetchContext, params: dict) -> dict:
    return await spotify.account().play(
        uri=str(params.get("uri") or ""),
        query=str(params.get("query") or ""),
        kind=str(params.get("kind") or ""),
        device=str(params.get("device") or ""),
    )


async def pause(source: Source, context: FetchContext, params: dict) -> dict:
    return await spotify.account().simple("PUT", "pause")


async def next_song(source: Source, context: FetchContext, params: dict) -> dict:
    return await spotify.account().simple("POST", "next")


async def previous_song(source: Source, context: FetchContext, params: dict) -> dict:
    return await spotify.account().simple("POST", "previous")


async def transfer(source: Source, context: FetchContext, params: dict) -> dict:
    return await spotify.account().transfer(
        str(params.get("device") or ""), params.get("play") is not False
    )


async def volume(source: Source, context: FetchContext, params: dict) -> dict:
    percent = whole(params.get("percent"), 0, 100)
    return await spotify.account().simple("PUT", "volume", volume_percent=percent)


async def seek(source: Source, context: FetchContext, params: dict) -> dict:
    position = whole(params.get("position_ms"), 0, 24 * 3600 * 1000)
    return await spotify.account().simple("PUT", "seek", position_ms=position)


async def shuffle(source: Source, context: FetchContext, params: dict) -> dict:
    state = "true" if params.get("on") else "false"
    return await spotify.account().simple("PUT", "shuffle", state=state)


async def repeat(source: Source, context: FetchContext, params: dict) -> dict:
    mode = str(params.get("mode") or "off")
    if mode not in spotify.REPEATS:
        raise spotify.SpotifyError("Repeat is off, context or track.")
    return await spotify.account().simple("PUT", "repeat", state=mode)


async def search(source: Source, context: FetchContext, params: dict) -> dict:
    found = await spotify.account().search(
        str(params.get("query") or ""), str(params.get("kind") or "track")
    )
    return {"results": found}


SPOTIFY_PROVIDER = Provider(
    key=what_to_fetch,
    fetch=fetch,
    actions={
        "play": play,
        "pause": pause,
        "next": next_song,
        "previous": previous_song,
        "transfer": transfer,
        "volume": volume,
        "seek": seek,
        "shuffle": shuffle,
        "repeat": repeat,
        "search": search,
    },
    lookups=frozenset({"search"}),
)
