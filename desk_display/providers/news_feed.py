"""News sources: an RSS or Atom feed turned into a list of headlines.

Options: `url` (placeholders as for JSON sources) and `max_items`.
"""

import asyncio
import calendar
import html
import re

import feedparser

from desk_display.providers.web import resolve_url
from desk_display.sources import FetchContext, Provider, Source

DEFAULT_MAX_ITEMS = 20
MAX_SUMMARY_LENGTH = 700
MAX_TITLE_FROM_SUMMARY = 200
TAG_PATTERN = re.compile(r"<[^>]+>")
SPACE_PATTERN = re.compile(r"\s+")


def plain_text(markup: str) -> str:
    return SPACE_PATTERN.sub(" ", html.unescape(TAG_PATTERN.sub(" ", markup))).strip()


def find_image(entry: dict) -> str | None:
    for key in ("media_content", "media_thumbnail"):
        for media in entry.get(key, []):
            if media.get("url"):
                return media["url"]
    for link in entry.get("links", []):
        if link.get("rel") == "enclosure" and link.get("type", "").startswith("image/"):
            return link.get("href")
    return None


def parse_feed(text: str, max_items: int) -> dict:
    parsed = feedparser.parse(text)
    items = []
    for entry in parsed.entries[:max_items]:
        moment = entry.get("published_parsed") or entry.get("updated_parsed")
        summary = plain_text(entry.get("summary", ""))
        items.append(
            {
                # A post on a social site has no title; its own words stand in.
                "title": plain_text(entry.get("title", "")) or summary[:MAX_TITLE_FROM_SUMMARY],
                "link": entry.get("link", ""),
                "summary": summary[:MAX_SUMMARY_LENGTH],
                # Seconds since the epoch, or None when the feed gives no date.
                "published": calendar.timegm(moment) if moment else None,
                "image": find_image(entry),
            }
        )
    return {"title": parsed.feed.get("title", ""), "items": items}


async def fetch_feed(source: Source, context: FetchContext, url: str) -> dict:
    response = await context.client.get(url)
    response.raise_for_status()
    max_items = source.options.get("max_items", DEFAULT_MAX_ITEMS)
    return await asyncio.to_thread(parse_feed, response.text, max_items)


FEED_PROVIDER = Provider(key=resolve_url, fetch=fetch_feed)
