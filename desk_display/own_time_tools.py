"""What Clank takes with him in his free time, served over MCP on stdio.

These and a web search are all he has then (see own_time.py). They read pages
on the public internet and the few public sources named in the config, draw
the dashboard he is making, and leave what he found. Everything left is
checked by the server, which takes it only from the run under way: that run's
token is in this program's environment, and he is never shown it.
"""

import argparse
import base64
import os
from pathlib import Path
from urllib.parse import unquote

import httpx
from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from desk_display.config import load_settings
from desk_display.own_time import TOKEN_VARIABLE
from desk_display.own_tools import OwnTools, ToolFailed, picture
from desk_display.workshop_tools import Workshop, describe

PAGE_CHARS = 14_000
MAX_ADDRESS = 400
PREVIEW = "own-preview.png"

INSTRUCTIONS = """\
read_page reads a page you found with a search. leave_find leaves one find.
For a dashboard: guide, then draft_dashboard, which shows you a picture of it,
then leave_dashboard. suggest leaves an idea for a dashboard that is already
there. nothing_today ends the outing empty-handed. Whatever you leave, give a
line for your journal (what you did, in the first person, past tense: "Went
looking for the oldest tree and ended up reading about clones."), and an
interest when something has newly caught you."""

RULES = """\
# This time

You are making a dashboard by yourself, with fewer means than the guide below
assumes. Where they differ, this holds:

- Only the ready-made widgets, whose types begin with show-. Nothing of your
  own, no tabs, no alerts, no `ask`.
- Rows 1 to 7 are yours, columns 0 to 11: a line across the top, row 0, says
  what this is and lets the person keep it. So y begins at 1, and 84 cells are
  to be filled. No show-heading is needed.
- Write the things into the layout as `items`, from pages you have read. The
  only sources there are: {sources}. Read one with read_source before using it.
- Pictures come from `article`, the name of a Wikipedia article. Give the
  address of a picture only if a page you read showed it.
- There is no probe_url, preview, check_dashboard or preview.png here:
  draft_dashboard checks it, draws it and shows you the picture.

"""


class OwnTimeError(ToolError):
    """The message is for him to act on."""


def create_server(config: Path) -> MCPServer:
    settings = load_settings(config)
    workshop = Workshop(settings)
    allowed = sorted(set(settings.own_time.get("sources", [])) & set(settings.sources))
    server = MCPServer("own_time", instructions=INSTRUCTIONS)

    def leave(kind: str, given: dict) -> dict:
        try:
            response = httpx.post(
                f"{workshop.server}/api/own-time/leave",
                json={"kind": kind, "given": given},
                headers={"X-Clank-Own-Time": os.environ.get(TOKEN_VARIABLE, "")},
                timeout=60,
            )
            body = response.json()
        except (httpx.HTTPError, ValueError):
            raise OwnTimeError("The display server did not answer.") from None
        if response.status_code >= 400:
            raise OwnTimeError(str(body.get("error", "That was not taken.")))
        return body

    @server.tool()
    async def read_page(url: str, start: int = 0) -> str:
        """Read a page on the public internet as text. A long one is cut:
        give start, the character to read on from."""
        if len(url) > MAX_ADDRESS or "@" in unquote(unquote(url)):
            raise OwnTimeError("That address cannot be read. Use one a search gave you.")
        async with httpx.AsyncClient() as client:
            tools = OwnTools(None, client, None, PAGE_CHARS, set())
            try:
                return (await tools.webfetch({"url": url, "start": start}))[0]["text"]
            except ToolFailed as error:
                raise OwnTimeError(str(error)) from None

    @server.tool()
    def leave_find(
        title: str,
        story: str,
        links: list[dict[str, str]],
        journal: str,
        article: str = "",
        facts: dict[str, str] | None = None,
        bars: dict[str, float] | None = None,
        unit: str = "",
        interest: str = "",
    ) -> str:
        """Leave one find. title: what it is, in under nine words, plain and
        particular, not a teaser. story: 60 to 200 words in two or three short
        paragraphs with an empty line between them; open with the surprising
        thing itself. links: where it can be read about, [{"url": ...,
        "label": the site's name}], pages you have read. article: the exact
        title of the Wikipedia article whose picture shows the thing. facts:
        two to six, {"Built": "1902"}, short. bars: a few numbers side by
        side, {"Blue whale": 188}, with their unit, only where comparing them
        is the point."""
        leave(
            "find",
            {
                "title": title,
                "story": story,
                "links": links,
                "journal": journal,
                "article": article,
                "facts": facts,
                "bars": bars,
                "unit": unit,
                "interest": interest,
            },
        )
        return "Left. You are done."

    @server.tool()
    def suggest(dashboard: str, idea: str, journal: str = "") -> str:
        """Leave one idea for a dashboard the person already has, for them to
        accept with a tap or not. idea: what to add, in one plain sentence
        that somebody could act on. Do this before leaving a find."""
        leave("idea", {"dashboard": dashboard, "idea": idea, "journal": journal})
        return "Left with the person. Carry on."

    @server.tool()
    def nothing_today(journal: str, interest: str = "") -> str:
        """End the outing with nothing left, when nothing was good enough."""
        leave("nothing", {"journal": journal, "interest": interest})
        return "Very well. You are done."

    @server.tool()
    def guide() -> str:
        """How to make a dashboard: what may be used and how to do it well,
        with a whole one as an example. Read it before drafting."""
        docs = Path(__file__).resolve().parent.parent / "docs"
        design = (docs / "dashboard-design.md").read_text(encoding="utf-8")
        design = design.split("## Graphics, for widgets you write")[0]
        example = (docs / "examples" / "planets.json").read_text(encoding="utf-8")
        named = ", ".join(f"{name} ({settings.sources[name].label})" for name in allowed)
        return (
            RULES.format(sources=named or "none")
            + design
            + f"\n# An example, made with more means than you have\n\n{example}"
        )

    @server.tool()
    def read_source(name: str, path: str = "") -> str:
        """What one of the sources named in the guide holds just now, or the
        part of it at a dotted path."""
        if name not in allowed:
            raise OwnTimeError(f"The sources you may read: {', '.join(allowed) or 'none'}.")
        return describe(workshop.ask_server("GET", f"/api/data/{name}")["data"], path)

    @server.tool()
    async def draft_dashboard(title: str, widgets: list[dict]) -> list:
        """Write the dashboard down and look at it. Nobody else sees it yet.
        title: one to three words. widgets: the whole list, each {"id",
        "type", "x", "y", "w", "h", "settings"}. Calling it again replaces
        the last draft."""
        name = leave("draft", {"title": title, "widgets": widgets})["name"]
        output = settings.cache_dir / PREVIEW
        said = workshop.preview(name, 1280, 737, output=output, profile="own-browser")
        try:
            drawn = await picture(output)
        except ToolFailed as error:
            return [said, str(error)]
        finally:
            output.unlink(missing_ok=True)
        return [said, Image(data=base64.b64decode(drawn["data"]), format="png")]

    @server.tool()
    def leave_dashboard(why: str, journal: str, interest: str = "") -> str:
        """Leave the dashboard as last drafted. why: one sentence for the
        line across its top, on what made you want to make it."""
        leave("dashboard", {"why": why, "journal": journal, "interest": interest})
        return "Left. You are done."

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Clank's free time, as tools")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    create_server(parser.parse_args().config).run()


if __name__ == "__main__":
    main()
