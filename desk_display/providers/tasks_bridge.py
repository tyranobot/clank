"""The person's Google Tasks lists, through their own Apps Script bridge.

`tools/google-tasks-bridge.gs`, deployed under the person's Google account,
gives a private address (tasks_bridge_url under [variables]) that lists what
is still to do on each list, adds an item and checks one off. What is added
here shows in the Google Tasks app on their phone, and the other way round.

The data is {"lists": [{id, name, items: [{id, title, notes, due}]}]}: only
what is not yet done. Actions: "add" {title, list} (the list is made if there
is none of that name; with no name, the account's first list), "done"
{list_id, id}, "undo" {list_id, id}.
"""

import httpx

from desk_display.providers.web import refresh_now, resolve_url
from desk_display.sources import FetchContext, Provider, Source, SourceError

MAX_TITLE_LENGTH = 200
MAX_NAME_LENGTH = 80
MAX_ID_LENGTH = 300
TIMEOUT_SECONDS = 30


async def send(source: Source, context: FetchContext, request: dict) -> object:
    """Ask the bridge for something, and give back what it answers."""
    url = resolve_url(source, context, {})
    if not url.strip():
        # The line is in config.local.toml with nothing between its quotes yet.
        raise SourceError("Set tasks_bridge_url under [variables] in config.local.toml")
    try:
        response = await context.client.post(
            url,
            json=request,
            timeout=TIMEOUT_SECONDS,
            follow_redirects=True,
        )
        response.raise_for_status()
        body = response.json()
    except (httpx.HTTPError, ValueError):
        # Not the error's own text: it would include the secret address.
        raise SourceError("The lists could not be reached.") from None
    if not isinstance(body, dict) or not body.get("ok"):
        said = body.get("error") if isinstance(body, dict) else None
        raise SourceError(str(said or "The lists refused that.")[:200])
    return body.get("result")


def tidy(text: object, most: int) -> str:
    return " ".join(str(text or "").split())[:most]


async def fetch_lists(source: Source, context: FetchContext, url: str) -> dict:
    found = await send(source, context, {"action": "list"})
    lists = []
    for one in found if isinstance(found, list) else []:
        items = [
            {
                "id": str(item.get("id", "")),
                "title": tidy(item.get("title"), MAX_TITLE_LENGTH),
                "notes": tidy(item.get("notes"), MAX_TITLE_LENGTH),
                "due": str(item.get("due") or "")[:40],
            }
            for item in one.get("items") or []
            if isinstance(item, dict) and not item.get("done")
        ]
        lists.append(
            {
                "id": str(one.get("id", "")),
                "name": tidy(one.get("name"), MAX_NAME_LENGTH),
                "items": items,
            }
        )
    return {"lists": lists}


async def add_item(source: Source, context: FetchContext, params: dict) -> object:
    title = tidy(params.get("title"), MAX_TITLE_LENGTH)
    if not title:
        raise SourceError("An item needs a name.")
    request = {"action": "add", "title": title, "list": tidy(params.get("list"), MAX_NAME_LENGTH)}
    return await send(source, context, request)


def named(params: dict) -> dict:
    """Which item on which list, as the bridge's own ids."""
    found = {key: params.get(key) for key in ("list_id", "id")}
    if not all(isinstance(one, str) and 0 < len(one) <= MAX_ID_LENGTH for one in found.values()):
        raise SourceError("Which item, on which list?")
    return found


async def check_off(source: Source, context: FetchContext, params: dict) -> object:
    return await send(source, context, {"action": "done", **named(params)})


async def put_back(source: Source, context: FetchContext, params: dict) -> object:
    return await send(source, context, {"action": "undo", **named(params)})


TASKS_BRIDGE_PROVIDER = Provider(
    key=resolve_url,
    fetch=fetch_lists,
    actions={"refresh": refresh_now, "add": add_item, "done": check_off, "undo": put_back},
)
