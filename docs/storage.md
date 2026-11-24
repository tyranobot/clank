# Keeping Clank's storage in check

Clank runs all day, every day, on one small computer. This is what he writes to disk, what stops each thing growing, and the rule for anything new that would keep history.

The short version: **nothing Clank writes may grow without a limit that is written down here and enforced in code.** Today every item has one, and the whole of it comes to well under a gigabyte, most of which is voice models that never change.

## What is written, and what bounds it

| What | Where | Size now | What bounds it |
|---|---|---|---|
| Live source data | Memory only | A few MB | One copy per source; never written to disk. A new fetch replaces the old one |
| Boats heard on an AIS Stream source | Memory only | Small | At most 500 per source (`MAX_VESSELS` in `providers/ais_stream.py`), each dropped after `keep_minutes` of silence; the connection closes when nobody has read it for three minutes |
| Copies fetched with a display's own values (a location, a stock symbol) | Memory only | Small | The most recent 100 that no display is watching; `MAX_VALUE_SLOTS` in `sources.py` |
| Sources marked `persist` (APIs that charge) | `.cache/<source>.json` | Under 1 MB | One file per source, overwritten |
| Server and speech-to-text logs | `.cache/logs/*.log` | Under 1 MB | Routine requests are not logged at all. A log over 10 MB is cut to its newest 1 MB, daily |
| Wake phrase debug recordings | `.cache/logs/wake-*.wav` | None unless debugging | One 1 MB file per display, overwritten, and deleted after 2 days |
| Save points for undo | `.cache/savepoints/` | 2 MB | The newest 30; `KEEP` in `savepoints.py` |
| The load of this computer, for the Computer dashboard's charts | Memory only | Small | The last 60 samples and 240 half-minute averages (two hours); `RECENT_SAMPLES` and `HISTORY_POINTS` in `providers/computer.py` |
| What drawings found wrong, and how dashboards run on each display | Memory only | Small | The latest for 60 dashboards, 30 findings of 300 characters each, and for 80 pairs of display and dashboard; `CHECKS_KEPT` and `PACE_KEPT` in `server.py` |
| The order of the dashboards | `dashboards/.order.json` | Under 1 KB | Only the names of dashboards that exist, once each; `write_order` in `dashboards.py` |
| Whether alerts are paused | `dashboards/.alerts.json` | Under 100 bytes | One fixed key; `pause` in `alerts.py`. A layout holds at most 12 alerts (`MAX_ALERTS`), inside its own size limit |
| Alerts raised, and what each rule last saw | Memory only | Small | The last 30 raised, open ones dropped after 12 hours, 500 remembered items per rule; `RECENT_KEPT`, `OPEN_SECONDS` and `KNOWN_KEPT` in `alerts.py` |
| Trashed dashboards | `dashboards/.trash/` | A few KB | Deleted for good after 30 days |
| The conversation in progress | `.cache/voice-session.json` | A few KB | At most 40 exchanges of 4,000 characters; emptied when the conversation ends, half an hour after its last exchange |
| The Spotify sign-in | `.cache/spotify-account.json` | Under 1 KB | One file, overwritten when the token is renewed |
| Alarms | `.cache/alarms.json` | A few KB | At most 50; finished ones are removed |
| The headless browser's profiles | `.cache/screen-browser/`, `preview-browser/` | 12 MB | Emptied when either passes 200 MB |
| Screen picture, screen report, server status, preview | Beside the config | 2 MB | One file each, overwritten |
| Pictures from Clank's last watch of the game on the tablet | `game-look-<n>.jpg` beside the config | About 6 MB | At most 24 of 2 MB each, and the last watch's are deleted as the next begins; `PICTURES_KEPT` and `PICTURE_BYTES` in `tablet_tools.py` |
| What a dashboard's widgets keep, and what a person has put in them | `dashboards/<name>.local.json`, not tracked | A few KB | One file per layout, overwritten; at most 512 KB (`MAX_LAYOUT_BYTES` in `dashboards.py`), and each widget caps what it adds. Goes to the trash with its dashboard |
| Pokemon Champions battles recorded on the battle widget | Its `battles` setting, in the dashboard's companion file | A few KB | The newest 200 (`BATTLES_KEPT` in `client/widgets/champions.js`), each a date, a result, a team's name and up to fourteen names; the layout file has its own size limit |
| Clank's notes | `clank-notes.md` | A few KB | He is shown only the first 4,000 characters, so there is no use in it growing |
| Voice and wake models | `.cache/kokoro/`, `.cache/wake/`, `models/` | 360 MB | Fixed |
| Libraries and fonts for the display | `client/vendor/` | 1.4 MB (2,400 small icon files) | Fixed; tracked in the repository |
| The built Android app | `.cache/clank.apk` | 1 MB | One file, overwritten |

The daily tidy is `desk_display/housekeeping.py`. It runs when the server starts and every 24 hours after, and logs what it did. `tools/dev/services.sh status` prints what the cache folder is using.

## Outside the project, and not Clank's to tidy

| What | Where | Note |
|---|---|---|
| Clank's conversations | `~/.claude/projects/<this project>/` | Claude Code keeps a record of every conversation, including each picture of the screen he looked at, and deletes records older than 30 days by itself (`cleanupPeriodDays` in Claude Code's settings). Expect tens of megabytes. Lower that setting if it matters |
| Speech models | `~/.cache/huggingface/` | About 2 GB, fixed: Whisper and Pocket TTS |
| Python packages | `.venv/`, `~/vllm/`, `~/.cache/uv/` | About 5 GB together, fixed. The uv cache can be cleared with `uv cache clean` while the server is stopped |
| Android build tools | Homebrew, `~/.gradle/` | About 1.5 GB, fixed; only needed to rebuild the app |

## Why live updates do not add to any of this

Making the display feel live changed how often data is fetched, not how much is kept.

- A source is fetched at most once per its `refresh_seconds`, and only while some display has asked for it lately. With no display awake, nothing is fetched.
- Each fetch replaces the one before, in memory. There is no log of past values.
- The request log is where polling used to show up: thousands of lines an hour. Those lines are no longer written.

So ten-second scores cost network requests while someone is watching, and no disk at all.

## The rule for history

Nothing keeps history today. When something should (a price over a week, the temperature over a day, how long a build has been broken), it follows these rules, so that the first tracker and the fiftieth cost about the same.

1. **Opt in per source.** A source keeps history only with `history = true`. Nothing is recorded by default.
2. **Record changes, not polls.** A value is written only when it differs from the last one written. A score that has not moved in an hour is one row, not 360.
3. **One store, with a hard cap.** A single SQLite file, `.cache/history.db`, capped at 200 MB in total. Past the cap, the oldest rows of the largest series go first.
4. **Thin out as it ages.** Per series:

   | Age | What is kept |
   |---|---|
   | The last 24 hours | Every recorded change |
   | 1 to 30 days | One value per 5 minutes |
   | 30 days to a year | One value per hour |
   | Over a year | One value per day, or nothing if `history_days` says so |

5. **Keep the number, not the reply.** A source names what to record (`history_fields = ["price", "change"]`). The whole reply, which may be hundreds of kilobytes, is never stored.
6. **Tidy with everything else.** Thinning and the cap run in the same daily housekeeping, and the store's size appears in the status report.

At those rates a busy series (a value changing every ten seconds, all day) comes to about 3 MB a year after thinning. Fifty of them fit in the cap with room to spare.

Widgets would read history through the server (`/api/history/<source>?field=...&since=...`), never by keeping their own.

## If the disk fills anyway

The cure for "the disk is full" on this computer has so far been things other than Clank: a game, a container system, an editor's cache. `docs/operations.md` records what happened when it filled. Clank's own share is small and bounded; look elsewhere first.
