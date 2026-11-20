"""JSON-over-HTTP sources.

Options:
  url              may contain {placeholders}: any key under [variables] in the
                   config, plus {year}, {month} and {day} for today's local date
  capture_headers  response headers to pass along (an API's quota counters,
                   say). When set, the data is {"body": ..., "headers": {...}}.

The "refresh" action drops the cached copy so the next read fetches again.
"""

from datetime import datetime

from desk_display.sources import FetchContext, Provider, Source, SourceError


def resolve_url(source: Source, context: FetchContext, client_values: dict) -> str:
    now = datetime.now()
    values = {
        **context.variables,
        **client_values,
        "year": f"{now:%Y}",
        "month": f"{now:%m}",
        "day": f"{now:%d}",
    }
    try:
        return source.options["url"].format_map(values)
    except KeyError as missing:
        raise SourceError(f"Set {missing.args[0]} under [variables] in config.local.toml") from None


async def fetch_json(source: Source, context: FetchContext, url: str) -> object:
    response = await context.client.get(url)
    response.raise_for_status()
    wanted = source.options.get("capture_headers")
    if not wanted:
        return response.json()
    return {
        "body": response.json(),
        "headers": {name: response.headers.get(name) for name in wanted},
    }


async def refresh_now(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: nothing to do here; the cache drops its copy after any action."""
    return {"ok": True}


JSON_PROVIDER = Provider(key=resolve_url, fetch=fetch_json, actions={"refresh": refresh_now})
