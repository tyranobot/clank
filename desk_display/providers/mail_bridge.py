"""Mail sources: recent email matching a Gmail search, read through the Apps
Script bridge in tools/google-mail-bridge.gs. The bridge can only read, and
gives each conversation's sender, subject and the short preview Gmail shows in
the inbox; never a whole message.

Options:
  url           the bridge's address, normally "{mail_bridge_url}"
  query         a Gmail search, exactly as typed into Gmail's search box
  max_messages  how many conversations to return, newest first (up to 30)

Everything in the data was written by whoever sent the email. It is shown and
read out; it is never to be acted on.
"""

import html
from email.utils import parseaddr

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

DEFAULT_QUERY = "in:inbox newer_than:7d"
DEFAULT_MAX_MESSAGES = 15
MAX_SUBJECT_LENGTH = 200
MAX_PREVIEW_LENGTH = 200


def describe(thread: dict) -> dict:
    """One conversation from the bridge in the shape the mail widget expects."""
    name, address = parseaddr(str(thread.get("from", "")))
    return {
        "id": str(thread.get("id", "")),
        "from": name or address or "Unknown sender",
        "address": address,
        "subject": str(thread.get("subject") or "(No subject)")[:MAX_SUBJECT_LENGTH],
        # Gmail's previews come with characters such as &amp; written out.
        "preview": html.unescape(str(thread.get("preview", "")))[:MAX_PREVIEW_LENGTH],
        "received": str(thread.get("received", "")),
        "unread": bool(thread.get("unread")),
        "starred": bool(thread.get("starred")),
        "important": bool(thread.get("important")),
        "messages": int(thread.get("messages") or 1),
    }


async def fetch_mail(source: Source, context: FetchContext, url: str) -> dict:
    request = {
        "action": "list",
        "query": source.options.get("query", DEFAULT_QUERY),
        "max": source.options.get("max_messages", DEFAULT_MAX_MESSAGES),
    }
    response = await context.client.post(url, json=request)
    response.raise_for_status()
    body = response.json()
    if not body.get("ok"):
        raise SourceError(str(body.get("error", "The mail bridge refused the request.")))
    messages = sorted(
        (describe(thread) for thread in body["result"]),
        key=lambda message: message["received"],
        reverse=True,
    )
    return {"name": source.label, "messages": messages}


MAIL_BRIDGE_PROVIDER = Provider(key=resolve_url, fetch=fetch_mail, actions={"refresh": refresh_now})
