"""Draw a dashboard, or the whole display, as a picture to look at.

    uv run python tools/dev/look.py home                  # a dashboard, wide
    uv run python tools/dev/look.py home --tablet         # upright, as the tablet shows it
    uv run python tools/dev/look.py --shell               # the display with its dock and overlays
    uv run python tools/dev/look.py sports --widget nfl   # one widget filling the screen
    uv run python tools/dev/look.py sports --widget nfl --tap 0   # and the page its first game opens
    uv run python tools/dev/look.py team --tab Season --value team=BUF   # a tab, with a value
    uv run python tools/dev/look.py sports --width 1280 --height 800 --out /tmp/sports.png
    uv run python tools/dev/look.py home --theme pixel    # in one of the looks, whatever the displays wear

It uses the headless browser named under [screen] in the config, pointed at the
running display server, and prints where the picture was saved. Read the file
to see it. The default place is the system's temporary folder, so nothing is
left in the project.
"""

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))

from desk_display.config import load_settings


def main() -> None:
    parser = argparse.ArgumentParser(description="Draw a dashboard as a picture.")
    parser.add_argument("dashboard", nargs="?", default="home")
    parser.add_argument(
        "--shell", action="store_true", help="the whole display rather than one dashboard"
    )
    parser.add_argument("--tablet", action="store_true", help="800 x 1186, the tablet held upright")
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=800)
    parser.add_argument("--widget", help="the id of one widget, drawn filling the screen")
    parser.add_argument(
        "--tap",
        help="with --widget: press the nth thing that answers a tap first (0 is the first); "
        "2,0 presses the third, then the first on the page that opens",
    )
    parser.add_argument("--tab", help="the title of one tab of the layout")
    parser.add_argument(
        "--value", action="append", default=[], help="name=value, in place of the layout's own"
    )
    parser.add_argument(
        "--theme",
        help="draw it in one of the looks (classic, tonal, hardware, glance, pixel, noir, broadsheet, "
        "blueprint, porcelain, deco, blocks, departures)",
    )
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    settings = load_settings(PROJECT / "config.toml")
    base = f"http://{settings.hosts[0]}:{settings.port}"
    width, height = (800, 1186) if args.tablet else (args.width, args.height)
    if args.shell:
        url = f"{base}/"
    elif (settings.dashboards_dir / f"{args.dashboard}.html").is_file():
        url = f"{base}/dashboards/{args.dashboard}"
    elif (settings.dashboards_dir / f"{args.dashboard}.json").is_file():
        url = f"{base}/board?name={args.dashboard}&snapshot={settings.screen.settle_ms}"
        if args.widget:
            # Pressing things takes time, so the picture waits longer.
            wait = settings.screen.settle_ms * (2 if args.tap else 1)
            url = f"{base}/board?name={args.dashboard}&snapshot={wait}&widget={quote(args.widget)}"
            if args.tap:
                url += f"&tap={quote(args.tap, safe=',')}"
        if args.tab:
            url += f"&tab={quote(args.tab)}"
        for pair in args.value:
            topic, _, value = pair.partition("=")
            url += f"&{quote(topic)}={quote(value)}"
    else:
        sys.exit(f"There is no dashboard named '{args.dashboard}'.")
    if args.theme:
        url += ("&" if "?" in url else "?") + f"theme={quote(args.theme)}"
    folder = Path(tempfile.mkdtemp(prefix="clank-look-"))
    out = args.out or folder / f"{'shell' if args.shell else args.dashboard}-{width}x{height}.png"
    values = {
        "url": url,
        "output": str(out),
        "width": width,
        "height": height,
        "profile": str(folder / "browser"),
    }
    began = time.time()
    command = [part.format_map(values) for part in settings.screen.command]
    subprocess.run(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=settings.screen.timeout_seconds + 15,
        check=False,
    )
    if not out.exists():
        sys.exit(
            "The picture could not be drawn. Is the display server running? (tools/dev/services.sh status)"
        )
    print(out)
    # What the drawing's own checks found (see inspect() in client/board.js).
    if not args.shell and began:
        try:
            with urlopen(f"{base}/api/checks/{quote(args.dashboard)}", timeout=5) as reply:
                found = json.load(reply)
        except (OSError, ValueError):
            found = {}
        if found.get("at", 0) >= began:
            print("\n".join(found["findings"]) or "The drawing's own checks found nothing wrong.")


if __name__ == "__main__":
    main()
