"""Draw a dashboard, or the whole display, as a picture to look at.

    uv run python tools/dev/look.py home                  # a dashboard, wide
    uv run python tools/dev/look.py home --tablet         # upright, as the tablet shows it
    uv run python tools/dev/look.py --shell               # the display with its dock and overlays
    uv run python tools/dev/look.py sports --width 1280 --height 800 --out /tmp/sports.png

It uses the headless browser named under [screen] in the config, pointed at the
running display server, and prints where the picture was saved. Read the file
to see it. The default place is the system's temporary folder, so nothing is
left in the project.
"""

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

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
    else:
        sys.exit(f"There is no dashboard named '{args.dashboard}'.")
    folder = Path(tempfile.mkdtemp(prefix="clank-look-"))
    out = args.out or folder / f"{'shell' if args.shell else args.dashboard}-{width}x{height}.png"
    values = {
        "url": url,
        "output": str(out),
        "width": width,
        "height": height,
        "profile": str(folder / "browser"),
    }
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


if __name__ == "__main__":
    main()
