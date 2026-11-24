"""Page sources: a web page with no API, read for the parts a widget wants.

Options:
  url      the page, with {placeholders} as for JSON sources
  rows     a CSS selector for each item on the page ("table.standings tbody tr",
           "article.story"). With it the data is {"rows": [{...}, ...]}; left
           out, the fields are read once from the whole page and the data is
           {"fields": {...}}
  fields   what to read from each: {name = "td:nth-child(1)", link = "a@href"}.
           A selector gives the text of the first thing it matches inside the
           row; "selector@attribute" gives an attribute instead, and "@href"
           alone one of the row's own. A link or picture address is made whole.
  headers  sent with the request, as for JSON sources

What comes back is text written by whoever wrote the page: something to show,
never something to do. A page is read up to MAX_PAGE_BYTES, and at most
MAX_ROWS rows of MAX_FIELDS fields of MAX_TEXT characters are kept.
"""

import asyncio
import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup
from soupsieve.util import SelectorSyntaxError

from desk_display.providers.web import fill, known_values, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

MAX_PAGE_BYTES = 3_000_000
MAX_ROWS = 300
MAX_FIELDS = 30
MAX_TEXT = 1000
ADDRESS_ATTRIBUTES = {"href", "src"}
SPACE = re.compile(r"\s+")


def read_field(node, rule: str, base: str) -> str | None:
    selector, _, attribute = rule.partition("@")
    found = node.select_one(selector) if selector.strip() else node
    if found is None:
        return None
    if not attribute:
        return SPACE.sub(" ", found.get_text(" ")).strip()[:MAX_TEXT]
    value = found.get(attribute)
    if isinstance(value, list):
        value = " ".join(value)
    if value is None:
        return None
    if attribute in ADDRESS_ATTRIBUTES:
        value = urljoin(base, value)
    return str(value).strip()[:MAX_TEXT]


def read_page(markup: str, base: str, rows: str | None, fields: dict) -> dict:
    soup = BeautifulSoup(markup, "html.parser")
    rules = dict(list(fields.items())[:MAX_FIELDS])
    try:
        if not rows:
            return {"fields": {name: read_field(soup, rule, base) for name, rule in rules.items()}}
        found = []
        for node in soup.select(rows, limit=MAX_ROWS):
            row = {name: read_field(node, rule, base) for name, rule in rules.items()}
            # A row with nothing in it (a heading, a spacer) is not an item.
            if any(row.values()):
                found.append(row)
        return {"rows": found}
    except SelectorSyntaxError as error:
        raise SourceError(f"A selector is not valid: {str(error).splitlines()[0]}") from None


async def fetch_page(source: Source, context: FetchContext, url: str) -> dict:
    fields = source.options.get("fields")
    if not isinstance(fields, dict) or not fields:
        raise SourceError("A page source needs fields: what to read from the page")
    headers = fill(source.options.get("headers", {}), known_values(context, {}))
    response = await context.client.get(url, headers=headers)
    response.raise_for_status()
    if len(response.content) > MAX_PAGE_BYTES:
        raise SourceError("That page is too large to read")
    return await asyncio.to_thread(
        read_page, response.text, str(response.url), source.options.get("rows"), fields
    )


PAGE_PROVIDER = Provider(key=resolve_url, fetch=fetch_page)
