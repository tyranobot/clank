"""Draw the app's icon, at every size it is needed in, from client/icon.svg.

    uv run --with playwright python tools/dev/icon.py

It writes the two pictures a browser and an iPhone use (client/icon-512.png and
icon-180.png) and the head alone, on nothing, for the Android app, which lays
it over a tile of its own (android/app/src/main/res/mipmap-anydpi-v26). Needs
Google Chrome on this computer.
"""

from pathlib import Path

from playwright.sync_api import sync_playwright

PROJECT = Path(__file__).resolve().parents[2]
ANDROID = PROJECT / "android/app/src/main/res/drawable-xxxhdpi/ic_launcher_head.png"

# Android's icon is drawn on a square half as wide again as the part that is
# seen, so that a launcher can cut its own shape and slide the head about.
WHOLE = 'viewBox="0 0 1024 1024"'
ROOMY = 'viewBox="-256 -256 1536 1536"'
ANDROID_PX = 432


def main() -> None:
    icon = (PROJECT / "client/icon.svg").read_text()
    head = icon.replace(WHOLE, ROOMY).replace('id="tile"', 'id="tile" display="none"')
    ANDROID.parent.mkdir(exist_ok=True)
    pictures = [
        (icon, 512, PROJECT / "client/icon-512.png"),
        (icon, 180, PROJECT / "client/icon-180.png"),
        (head, ANDROID_PX, ANDROID),
    ]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        for drawing, size, out in pictures:
            page = browser.new_page(viewport={"width": size, "height": size})
            page.set_content(
                f"<style>body{{margin:0}}svg{{display:block;width:{size}px}}</style>{drawing}"
            )
            page.screenshot(path=str(out), omit_background=drawing is head)
            print(out.relative_to(PROJECT))
        browser.close()


if __name__ == "__main__":
    main()
