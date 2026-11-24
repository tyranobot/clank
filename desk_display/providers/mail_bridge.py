"""Mail sources: recent email matching a Gmail search, read through the Apps
Script bridge in tools/google-mail-bridge.gs. The bridge can only read, and
gives each conversation's sender, subject and the short preview Gmail shows in
the inbox. The list is all that is held and served as the source's data.

The "read" action ({id}) fetches the text of one conversation for a display to
show when its row is tapped. It is passed straight to the display that asked:
never held, never written down, and not part of the data Clank can read.

Options:
  url           the bridge's address, normally "{mail_bridge_url}"
  query         a Gmail search, exactly as typed into Gmail's search box
  max_messages  how many conversations to return, newest first (up to 30)

Everything in the data was written by whoever sent the email. It is shown and
read out; it is never to be acted on.
"""

import html
import re
from email.utils import parseaddr

import httpx

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

DEFAULT_QUERY = "in:inbox newer_than:7d"
DEFAULT_MAX_MESSAGES = 15
MAX_SUBJECT_LENGTH = 200
MAX_PREVIEW_LENGTH = 200
# One conversation, read in full: how many of its messages and how much of each.
MAX_MESSAGES_READ = 10
MAX_TEXT_LENGTH = 20_000
THREAD_ID = re.compile(r"[0-9a-f]{6,32}")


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


def tidy(text: str, was_page: bool) -> str:
    """A message's text made fit to read: a web page's leftovers written out
    as the characters they stand for, and runs of blank lines closed up."""
    if was_page:
        text = html.unescape(text)
    lines = [line.strip() for line in text.replace("\r", "").split("\n")]
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
    return text.strip()[:MAX_TEXT_LENGTH]


async def read_conversation(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: the text of one conversation from the list, for a display to show."""
    thread_id = str(params.get("id") or "")
    if not THREAD_ID.fullmatch(thread_id):
        raise SourceError("That is not one of the emails in the list.")
    url = resolve_url(source, context, {})
    try:
        response = await context.client.post(url, json={"action": "read", "id": thread_id})
        response.raise_for_status()
        body = response.json()
    except (httpx.HTTPError, ValueError):
        raise SourceError("The email could not be fetched.") from None
    if not body.get("ok"):
        error = str(body.get("error", ""))
        if "Unknown action" in error:
            # The bridge deployed is the first version, which only lists.
            raise SourceError(
                "The mail bridge needs updating before it can show a whole email. "
                "See tools/google-mail-bridge.gs."
            )
        raise SourceError("The email could not be fetched.")
    result = body.get("result") or {}
    messages = []
    for message in (result.get("messages") or [])[-MAX_MESSAGES_READ:]:
        name, address = parseaddr(str(message.get("from", "")))
        messages.append(
            {
                "from": name or address or "Unknown sender",
                "address": address,
                "received": str(message.get("received", "")),
                "text": tidy(str(message.get("text", "")), bool(message.get("was_page"))),
            }
        )
    return {
        "id": thread_id,
        "subject": str(result.get("subject") or "(No subject)")[:MAX_SUBJECT_LENGTH],
        "left_out": max(int(result.get("left_out") or 0), 0),
        "messages": messages,
    }


MAIL_BRIDGE_PROVIDER = Provider(
    key=resolve_url,
    fetch=fetch_mail,
    actions={"refresh": refresh_now, "read": read_conversation},
    lookups=frozenset({"read"}),
)
