"""Combined sources: several other sources served as one, reshaped if wanted.

Options:
  sources  the names of the sources to put together
  select   a JMESPath expression (jmespath.org) applied to the result

The data is {"<name>": <that source's data>, ...}, or whatever `select` makes
of it: the scores and the standings joined by team, say, so that a widget
loads one thing. A part that cannot be read is null, and the rest still
serves. A combined source cannot include another combined source.
"""

import asyncio

from jmespath.exceptions import JMESPathError

from desk_display.providers.web import selected
from desk_display.sources import FetchContext, Provider, Source, SourceError

MAX_PARTS = 12


async def fetch_combined(source: Source, context: FetchContext, key: str) -> object:
    names = source.options.get("sources")
    if not isinstance(names, list) or not names or len(names) > MAX_PARTS:
        raise SourceError(f"A combined source needs sources: up to {MAX_PARTS} names")
    if context.read is None:
        raise SourceError("Combined sources cannot be read here")

    async def part(name: str) -> object:
        try:
            return (await context.read(name))["data"]
        except (KeyError, SourceError):
            return None

    data = dict(zip(names, await asyncio.gather(*(part(str(name)) for name in names)), strict=True))
    if all(value is None for value in data.values()):
        raise SourceError("None of its sources could be read")
    expression = source.options.get("select")
    if not expression:
        return data
    try:
        return selected(expression, data)
    except JMESPathError as error:
        raise SourceError(f"The select expression is not valid: {error}") from None


def constant_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return ""


COMBINE_PROVIDER = Provider(key=constant_key, fetch=fetch_combined)
