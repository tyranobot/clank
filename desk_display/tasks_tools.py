"""To-do and shopping list tools for the voice assistant, served over MCP on stdio.

Claude Code starts this module for the length of a voice request (see
`[voice.brain.mcp]` in the config). The lists are the person's own in Google
Tasks, reached through the `tasks` source of the running display server
(desk_display/providers/tasks_bridge.py), so what is changed here shows on
the displays and in the Google Tasks app on their phone.

Run by hand: python -m desk_display.tasks_tools --config config.toml
"""

import argparse
from pathlib import Path

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display.config import load_settings

SOURCE = "/api/data/tasks"
TIMEOUT_SECONDS = 40
INSTRUCTIONS = """\
The person's own lists in Google Tasks: things to do, shopping, anything
they keep a list of. A list is named as they name it ("groceries", "to do");
with no list named, use the one that fits, or their first. Adding makes a
list that does not exist yet, so check the names with show_lists before
adding to a list you have not seen. Add each thing as its own item. Adding
and checking off need no confirmation. Say back briefly what you did."""


class ListError(ToolError):
    """A request about the lists failed; the message is fit to say aloud."""


def create_server(base_url: str) -> MCPServer:
    server = MCPServer("lists", instructions=INSTRUCTIONS)

    def ask(method: str, path: str, body: dict | None = None) -> dict:
        try:
            response = httpx.request(method, base_url + path, json=body, timeout=TIMEOUT_SECONDS)
            answer = response.json()
        except (httpx.HTTPError, ValueError):
            raise ListError("The display server did not answer.") from None
        if response.status_code == 404 or "tasks_bridge_url" in str(answer.get("error", "")):
            raise ListError(
                "Google Tasks is not connected, so these tools do nothing yet. The person's"
                " lists are then the ones their dashboards keep (a to-do or groceries widget"
                " holds its items in its dashboard's local file): do what was asked there, as"
                " you would have without these tools, handing over if you must. Mention Google"
                " Tasks only if they ask about lists on their phone."
            )
        if response.status_code >= 400:
            raise ListError(str(answer.get("error", "That could not be done.")))
        return answer

    def held() -> list[dict]:
        return ask("GET", SOURCE)["data"]["lists"]

    def find(item: str, list_name: str) -> tuple[dict, dict]:
        """The list and the item on it that these words mean."""
        wanted = " ".join(item.lower().split())
        lists = [
            one
            for one in held()
            if not list_name or one["name"].lower() == list_name.strip().lower()
        ]
        exact = [
            (one, entry)
            for one in lists
            for entry in one["items"]
            if entry["title"].lower() == wanted
        ]
        near = exact or [
            (one, entry)
            for one in lists
            for entry in one["items"]
            if wanted and wanted in entry["title"].lower()
        ]
        if not near:
            raise ListError(f"There is no {item} on {'that list' if list_name else 'any list'}.")
        if len(near) > 1 and not exact:
            names = ", ".join(entry["title"] for _one, entry in near[:5])
            raise ListError(f"More than one item is like that: {names}. Which one?")
        return near[0]

    @server.tool()
    def show_lists() -> list[dict]:
        """Every list and what is still to do on each."""
        return [
            {"list": one["name"], "items": [entry["title"] for entry in one["items"]]}
            for one in held()
        ]

    @server.tool()
    def add_items(items: list[str], list_name: str = "") -> str:
        """Add one or more things to a list, each as its own item."""
        wanted = [" ".join(item.split()) for item in items if item.strip()][:20]
        if not wanted:
            raise ListError("Add what?")
        where = ""
        for item in wanted:
            where = ask("POST", f"{SOURCE}/actions/add", {"title": item, "list": list_name})["list"]
        return f"Added {', '.join(wanted)} to {where}."

    @server.tool()
    def check_off(item: str, list_name: str = "") -> str:
        """Mark something on a list as done, by its name or part of it."""
        one, entry = find(item, list_name)
        ask("POST", f"{SOURCE}/actions/done", {"list_id": one["id"], "id": entry["id"]})
        return f"Checked off {entry['title']} on {one['name']}."

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="List tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    settings = load_settings(args.config)
    create_server(f"http://{settings.hosts[0]}:{settings.port}").run()


if __name__ == "__main__":
    main()
