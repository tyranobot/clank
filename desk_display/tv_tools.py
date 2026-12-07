"""Television tools for the voice assistant, served over MCP on stdio.

Claude Code starts this module for the length of a voice request (see
`[voice.brain.mcp]` in the config). It speaks to a Samsung television on the
home network (desk_display/tv.py), which a person has to have paired first
with tools/tv_pair.py.

Run by hand: python -m desk_display.tv_tools --config config.toml
"""

import argparse
from pathlib import Path

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display import tv
from desk_display.config import load_settings

MAX_VOLUME_STEPS = 15
INSTRUCTIONS = f"""\
The television in the room: whether it is on, turning it on and off, its
volume, a few keys of its remote, and opening one of its apps. You cannot see
its screen and cannot move around inside an app, so open the app and say what
you opened; choosing a show there is for the person and their remote. The
keys are: {", ".join(tv.KEYS)}. When the television is the thing plainly
meant ("turn the TV down", "put Netflix on the TV") use these and not the
tablet's tools or the music's."""


class TvToolError(ToolError):
    """A request about the television failed; the message is fit to say aloud."""


def create_server(cache_dir: Path) -> MCPServer:
    server = MCPServer("tv", instructions=INSTRUCTIONS)

    def paired() -> dict:
        pairing = tv.load(cache_dir)
        if pairing is None:
            raise TvToolError(
                "The television has not been paired yet. A person does that once, at the"
                " computer with the television on, by running the pairing command and"
                " choosing Allow on the television's screen."
            )
        return pairing

    async def doing(work):
        try:
            return await work
        except tv.TvError as error:
            raise TvToolError(str(error)) from None

    @server.tool()
    async def tv_status() -> dict:
        """Whether the television can be reached and whether it is on."""
        return await doing(tv.status(paired(), cache_dir))

    @server.tool()
    async def tv_power(on: bool) -> str:
        """Turn the television on or off."""
        return await doing(tv.power(paired(), on, cache_dir))

    @server.tool()
    async def tv_volume(steps: int) -> str:
        """Turn the television up (positive) or down (negative) by this many
        steps of its volume. A little is 3, a lot is 8."""
        if not steps or abs(steps) > MAX_VOLUME_STEPS:
            raise TvToolError(f"Between 1 and {MAX_VOLUME_STEPS} steps, up or down.")
        key = "volume_up" if steps > 0 else "volume_down"
        await doing(tv.press(paired(), [key] * abs(steps)))
        return "Done."

    @server.tool()
    async def tv_press(key: str) -> str:
        """Press one key of the television's remote: mute (again to unmute),
        play, pause, stop, rewind, fast_forward, home, back, channel_up,
        channel_down, hdmi1 to hdmi4 or tv for where the picture comes from."""
        await doing(tv.press(paired(), [key]))
        return "Done."

    @server.tool()
    async def tv_apps() -> list[str]:
        """The names of the apps on the television."""
        return sorted(app["name"] for app in await doing(tv.apps(paired())))

    @server.tool()
    async def tv_open_app(name: str) -> str:
        """Open one of the television's apps by its name, or part of it. The
        television must be on."""
        return f"Opened {await doing(tv.open_app(paired(), name))}."

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Television tools for the voice assistant")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    create_server(load_settings(args.config).cache_dir).run()


if __name__ == "__main__":
    main()
