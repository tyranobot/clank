"""Bluesky sources: the posts of one of its public feeds, or of one account,
as a list of headlines (kind "feed", like a news feed).

Options:
  feed       the address of a feed, as Bluesky gives it:
             "at://did:plc:.../app.bsky.feed.generator/<name>"
  actor      or one account's handle ("someone.bsky.social") for its own posts
  max_items  how many posts to keep (default 20)
  trim       phrases to take out of every post: the words an account that
             relays things puts round each one
  skip       posts to leave out: a list of words or names. A post is dropped
             when its author's name or its text holds one of them, whatever
             the capitals (an account that only relays another site, say)

Nothing is signed in to: Bluesky serves these to anybody. What a post says is
text written by a stranger, something to show and never something to do.
"""

from datetime import datetime

from desk_display.sources import FetchContext, Provider, Source, SourceError

API = "https://public.api.bsky.app/xrpc"
DEFAULT_MAX_ITEMS = 20
MAX_TITLE_LENGTH = 200
MAX_SUMMARY_LENGTH = 700


def moment(text: object) -> int | None:
    try:
        return int(datetime.fromisoformat(str(text)).timestamp())
    except ValueError:
        return None


def headline(entry: dict, trim: list[str]) -> dict | None:
    post = entry.get("post") or {}
    author = post.get("author") or {}
    record = post.get("record") or {}
    text = str(record.get("text", ""))
    for phrase in trim:
        text = text.replace(phrase, " ")
    text = " ".join(text.split())
    # A post that shares a story carries the story's own title and picture.
    shared = (post.get("embed") or {}).get("external") or {}
    title = text or str(shared.get("title", ""))
    handle = str(author.get("handle", ""))
    if not title or not handle:
        return None
    key = str(post.get("uri", "")).rsplit("/", 1)[-1]
    if len(title) > MAX_TITLE_LENGTH:
        title = title[: MAX_TITLE_LENGTH - 1].rstrip() + "…"
    said = [text, str(shared.get("title", "")), str(shared.get("description", ""))]
    return {
        "title": title,
        "link": f"https://bsky.app/profile/{handle}/post/{key}",
        "summary": " · ".join(part for part in said if part)[:MAX_SUMMARY_LENGTH],
        "published": moment(record.get("createdAt")),
        "image": shared.get("thumb") if isinstance(shared.get("thumb"), str) else None,
        "author": str(author.get("displayName") or handle),
    }


async def fetch_posts(source: Source, context: FetchContext, key: str) -> dict:
    count = min(int(source.options.get("max_items", DEFAULT_MAX_ITEMS)), 50)
    if source.options.get("feed"):
        method, params = "app.bsky.feed.getFeed", {"feed": source.options["feed"]}
    elif source.options.get("actor"):
        method = "app.bsky.feed.getAuthorFeed"
        params = {"actor": source.options["actor"], "filter": "posts_no_replies"}
    else:
        raise SourceError("A Bluesky source needs a feed or an actor")
    # More are asked for than kept, so that leaving some out does not leave few.
    asked = min(count * 2, 100) if source.options.get("skip") else count
    response = await context.client.get(f"{API}/{method}", params={**params, "limit": asked})
    response.raise_for_status()
    trim = [str(phrase) for phrase in source.options.get("trim", [])]
    found = [headline(entry, trim) for entry in response.json().get("feed", [])]
    skipped = [str(word).lower() for word in source.options.get("skip", [])]
    # One account's own posts need not each say whose they are.
    if source.options.get("actor"):
        found = [item and {**item, "author": ""} for item in found]
    kept = [
        item
        for item in found
        if item
        and not any(word in f"{item['author']} {item['summary']}".lower() for word in skipped)
    ]
    return {"title": source.label, "items": kept[:count]}


def constant_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return ""


BLUESKY_PROVIDER = Provider(key=constant_key, fetch=fetch_posts)
