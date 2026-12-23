---
name: clank-look
description: Draw one of Clank's dashboards, or the whole display, to a picture and look at it. Use after any change to a widget, a layout, a stylesheet or the shell, before saying the change is done.
---

# Looking at the display

`tools/dev/look.py` draws with the headless browser from the config and prints the picture's path. Read that file to see it.

```
uv run python tools/dev/look.py home                 # wide, 1280 x 800
uv run python tools/dev/look.py home --tablet        # upright, 800 x 1186, as the tablet shows it
uv run python tools/dev/look.py --shell              # the whole display: dock, alarm screen, panels
uv run python tools/dev/look.py lab --width 600 --height 400
uv run python tools/dev/look.py sports --widget nfl             # one widget filling the screen
uv run python tools/dev/look.py sports --widget nfl --tap 0     # and the page its first game opens
uv run python tools/dev/look.py home --theme pixel              # in one look, whatever the displays wear

Without `--theme` a drawing is in the look the displays are wearing now, which may not be Classic: say `--theme classic` when that is the one you mean.
```

## What to check

- **Depth.** Every widget must do something when tapped: draw it with `--widget` and read the line along the bottom, which says how many things on it answer a tap, then draw a page behind it with `--tap`. `docs/clank-playbook.md` has the rule under "Depth".
- **Both shapes.** The tablet is used upright and on its side. Upright, widgets stack in one column; `portraitOrder` and `portraitRows` on a widget tune that.
- **Small and large.** A widget may be two cells or the whole screen. Draw it in a test layout at both sizes if its text is sized by hand.
- **The looks** if you touched a widget's styles, the board or the shell: of the twelve, five show nearly everything that goes wrong: `--theme hardware` (light: a literal colour or a missing role), `pixel` (square, wider type), `glance` (no tiles), `blocks` (every tile a different bright colour) and `deco` (cut corners, centered titles). After changing the board, the shell or a look itself, draw all twelve. `--shell --theme <name>` draws the strip of buttons in it; draw the shell alone, not several at once, or it is pictured before its dashboards have drawn.
- **The four flavours** if you touched colour: set `"flavor"` in the layout to `latte` (the light one) and look again. A literal colour shows up as unreadable text.
- **Error text.** A widget that shows a sentence instead of data is reporting a failure. Then read `server-status.json`: `sources_failing` for the source, `client_problems` for a script error with file and line. A drawing counts as a display, so its script errors are reported there too.

## Things it cannot show

- Edit mode, scrolling, and anything that needs a touch other than the taps `--widget` and `--tap` make.
- Sound.
- The Android app's own behaviour.
- **The tablet's larger text.** The tablet's page is 1280 x 737 with every piece of text drawn at 115% (Android's text size setting, measured on 7 December 2026); a drawing is at 100%. A tile whose text just fits in a drawing is cut on the tablet. Leave a fifth of a tile's height spare, and when it matters measure on the tablet itself: a few temporary lines in the widget that `PUT` what they find (`scrollWidth` against `clientWidth`, sizes) to `/api/checks/<some-name>`, read back with `curl`, then taken out.

To see what the real tablet is showing, read `screen-state.json` (its own report, always current) rather than drawing.

For a temporary test layout, write it to `dashboards/<name>.json`, look, and delete the file afterwards; the user's displays pick up every file in that folder at once.
