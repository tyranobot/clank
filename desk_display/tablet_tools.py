"""Tools for using the other apps on the display's tablet, served over MCP on stdio.

They work only where the display runs inside Clank's Android app (android/),
which can do what a web page in a browser cannot: see which apps are installed
and open them. Each tool asks the running display server, which asks the
tablet and waits for its answer.

Run by hand: python -m desk_display.tablet_tools --config config.toml
"""

import argparse
from pathlib import Path

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display.config import load_settings

TIMEOUT_SECONDS = 15
INSTRUCTIONS = """\
These open other apps on the tablet the display runs on. Opening one puts it
in front of the display, and you cannot be heard again until the person comes
back to Clank, so say what you are opening before you open it, and make the
opening your last step.
To put on a live game: find which service is showing it (an ESPN scoreboard
source lists each game's broadcasts), call list_apps to see which of the
person's apps carries that service, then open_link with a link straight to the
game or the live stream if you can find one, or open_app if you cannot. If no
installed app carries it, say which service has it instead of opening
something else."""


class TabletError(ToolError):
    """The tablet could not do what was asked; the message is fit to say aloud."""


def create_server(base_url: str) -> MCPServer:
    server = MCPServer("tablet", instructions=INSTRUCTIONS)

    def ask(action: str, **details: object) -> object:
        try:
            response = httpx.post(
                base_url + "/api/shell", json={"action": action, **details}, timeout=TIMEOUT_SECONDS
            )
            answer = response.json()
        except (httpx.HTTPError, ValueError):
            raise TabletError("The display server did not answer.") from None
        if response.status_code >= 400:
            raise TabletError(str(answer.get("error", "The tablet could not do that.")))
        return answer["result"]

    @server.tool()
    def list_apps() -> list[dict]:
        """The apps installed on the tablet that can be opened: each one's name
        and the package name open_app needs."""
        return ask("list_apps")

    @server.tool()
    def open_app(package: str) -> str:
        """Open an installed app, by the package name from list_apps."""
        if not ask("open_app", package=package):
            raise TabletError("That app is not installed on the tablet.")
        return "Opened. It is in front of the display now."

    @server.tool()
    def open_link(url: str) -> str:
        """Open a link on the tablet in whichever app handles it: a stream's
        own link opens in that service's app when it is installed, otherwise
        in the browser. Only http and https links."""
        if not url.startswith(("https://", "http://")):
            raise TabletError("Only web links can be opened.")
        if not ask("open_link", url=url):
            raise TabletError("Nothing on the tablet could open that link.")
        return "Opened. It is in front of the display now."

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Tablet tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    settings = load_settings(args.config)
    create_server(f"http://{settings.hosts[0]}:{settings.port}").run()


if __name__ == "__main__":
    main()
