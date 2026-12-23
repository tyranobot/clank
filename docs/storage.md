# Keeping Clank's storage in check

Clank runs all day, every day, on one small computer. This is what he writes to disk, what stops each thing growing, and the rule for anything new that would keep history.

The short version: **nothing Clank writes may grow without a limit that is written down here and enforced in code.** Today every item has one, and the whole of it comes to well under a gigabyte, most of which is voice models that never change. What he holds in memory is also written to small snapshots, so a restart loses nothing, and the past of a few chosen numbers is kept in one capped database.

## What is written, and what bounds it

| What | Where | Size now | What bounds it |
|---|---|---|---|
| Live source data | Memory, with a snapshot (below) | A few MB | One copy per source. A new fetch replaces the old one |
| Snapshots of what is held in memory, so that a restart loses nothing: the last copy of each source, boats heard, lock records, a thermostat's readings, this computer's load, what alerts have seen and raised | `.cache/state/<name>.json` | About 3 MB | One file per thing, overwritten: every 5 minutes if it changed (source copies hourly) and as the server stops. 2 MB a file (one that would be larger is not written), 50 MB for the folder (oldest written go first), and a file nothing has claimed for 30 days is deleted; `MAX_FILE_BYTES`, `MAX_FOLDER_BYTES` and `UNCLAIMED_DAYS` in `state.py`. They hold what the sources hold, email previews, calendar events and what a Garmin watch has recorded included; Clank cannot read `.cache/` |
| History: the past of the numbers a source names | `.cache/history.db` | Under 1 MB | 200 MB (`MAX_BYTES` in `history.py`): past it, the oldest tenth of the largest series goes, until it fits. Only changes are written, a minute apart at most, and they thin as they age. Not written at all while under 10 GB of disk is free |
| Boats heard on an AIS Stream source | Memory only | Small | At most 500 per source (`MAX_VESSELS` in `providers/ais_stream.py`), each dropped after `keep_minutes` of silence (twelve hours at most, `MAX_KEEP_MINUTES`); the connection closes when nobody has read it for three minutes, unless the source says `always` |
| Lock records read for a `lock_queue` source | Memory only | Small | The last answer for each lock, at most 30 locks per source (`MAX_LOCKS` in `providers/lock_queue.py`); the reading stops when nobody has read it for ten minutes, unless the source says `always` |
| A thermostat's readings, for a `homekit` source | Memory, with a snapshot | Small | 432 five-minute averages (a day and a half) and 2,880 minutes of what it was doing, per source; `HISTORY_POINTS` and `RAN_MINUTES` in `providers/homekit.py` |
| HomeKit pairing keys | `.cache/homekit.json` | Under 1 KB a device | Written only by `tools/homekit_pair.py`, run by a person; at most 8 devices (`MAX_DEVICES`) |
| The television's pairing | `.cache/tv.json` | Under 1 KB | One television; written only by `tools/tv_pair.py`, run by a person, and rewritten in place if the television's address changes |
| Notification subscriptions | `.cache/push.json` | Under 1 KB a browser | The key pair that signs what is sent, and at most 8 browsers (`MAX_SUBSCRIPTIONS` in `push.py`), the oldest going first; one the push service says is gone is dropped |
| Copies fetched with a display's own values (a location, a stock symbol) | Memory only | Small | The most recent 100 that no display is watching; `MAX_VALUE_SLOTS` in `sources.py` |
| The list of charts there are to browse, and those that could not be drawn (the `graphs` source) | Memory, with a snapshot | About 400 KB | 3,000 charts, read again weekly, and 2,000 that could not be drawn, each forgotten after 30 days; `MAX_CATALOGUE`, `MAX_UNUSABLE` and the rest at the top of `providers/graphs.py`. The charts themselves are in memory only, packed, the 120 opened last (`KEPT_CHARTS`) |
| Sources marked `persist` (APIs that charge) | `.cache/<source>.json` | Under 1 MB | One file per source, overwritten |
| Server and speech-to-text logs, and what `./clank` writes at login and before a restart (`autostart.log`, `check.log`) | `.cache/logs/*.log` | Under 1 MB | Routine requests are not logged at all. A log over 10 MB is cut to its newest 1 MB, daily |
| Wake phrase debug recordings | `.cache/logs/wake-*.wav` | None unless debugging | One 1 MB file per display, overwritten, and deleted after 2 days |
| Save points for undo | `.cache/savepoints/` | 2 MB | The newest 30; `KEEP` in `savepoints.py` |
| The load of this computer, for the Computer dashboard's charts | Memory only | Small | The last 60 samples and 240 half-minute averages (two hours); `RECENT_SAMPLES` and `HISTORY_POINTS` in `providers/computer.py` |
| What drawings found wrong, and how dashboards run on each display | Memory only | Small | The latest for 60 dashboards, 30 findings of 300 characters each, and for 80 pairs of display and dashboard; `CHECKS_KEPT` and `PACE_KEPT` in `server.py` |
| The order of the dashboards | `dashboards/.order.json` | Under 1 KB | Only the names of dashboards that exist, once each; `write_order` in `dashboards.py` |
| The look the displays wear | `dashboards/.theme.json`, not tracked | Under 100 bytes | One name out of twelve (`THEMES` in `dashboards.py`); `write_theme` writes nothing else, and the file is overwritten |
| The groups the dashboards are sorted into | `dashboards/.groups.json`, not tracked | Under 2 KB | At most 12 groups (`MAX_GROUPS`), names of 40 characters (`MAX_GROUP_NAME`), and only dashboards that exist, once each in a group; `write_groups` in `dashboards.py` |
| Whether alerts are paused | `dashboards/.alerts.json` | Under 100 bytes | One fixed key; `pause` in `alerts.py`. A layout holds at most 12 alerts (`MAX_ALERTS`), inside its own size limit |
| Alerts raised, and what each rule last saw | Memory only | Small | The last 30 raised, open ones dropped after 12 hours, 500 remembered items per rule; `RECENT_KEPT`, `OPEN_SECONDS` and `KNOWN_KEPT` in `alerts.py` |
| Trashed dashboards | `dashboards/.trash/` | A few KB | Deleted for good after 30 days |
| What a person picked for Clank to think with | `.cache/thinks-with.json` | One name | Written over each time (`voice.py`) |
| Conversations with a model at an endpoint | `.cache/brain/` | Up to a few MB each, pictures included; none with Claude Code | The newest 10, and 100 MB in all; tidied each time one is written. At most 40 pictures in one, and no longer than the model holds (`brain.py`) |
| The conversation in progress | `.cache/voice-session.json` | A few KB | At most 40 exchanges of 4,000 characters, each with one card at most (12 facts, 24 steps, 14 bars, each cut short); emptied when the conversation ends, half an hour after its last exchange |
| The Spotify sign-in | `.cache/spotify-account.json` | Under 1 KB | One file, overwritten when the token is renewed |
| The day-long token Garmin gives for the person's key | `.cache/garmin-token.json` | About 1 KB | One file, overwritten when the token is renewed (once a day), readable only by this user; a token over 20 KB is not written (`MAX_TOKEN_BYTES` in `providers/garmin.py`) |
| Parcels the person marked as arrived, for the `parcels` source | `.cache/parcels-marks.json` | Under 10 KB | The newest 200 marks, each a parcel's id, when, and whether the person said it came or had not (`MAX_MARKS` in `providers/parcels.py`); a file over 40 KB is not read (`MAX_MARK_BYTES`). What the emails said is held in memory only, for at most 400 conversations (`MAX_REMEMBERED`), and the source serves at most 80 parcels (`MAX_PARCELS`) |
| What was found playing on Spotify, to fill the gaps in its own list of what was played lately | `.cache/spotify-heard.json` | Under 30 KB | The newest 50, each once (`HEARD_KEPT` in `spotify.py`); removed on signing out |
| Groups locked with a PIN | `.cache/locks.json` | Under 2 KB | At most 12 groups (`MAX_LOCKED_GROUPS` in `locks.py`) of at most 200 names each; one file, overwritten. The PIN is in `config.local.toml`; which displays have a group open is in memory only |
| Alarms, timers and reminders | `.cache/alarms.json` | A few KB | At most 50; finished ones are removed |
| The stopwatch | `.cache/stopwatch.json` | Under 1 KB | One, with its last 50 laps |
| The headless browser's profiles | `.cache/screen-browser/`, `preview-browser/`, `own-browser/` | 12 MB | Emptied when either passes 200 MB |
| The profile of the browser that reads a shop's order page, for the `parcels` source | `.cache/page-browser/` | 6 MB, for a few seconds | A new one for each page, removed when the page has been read; whatever a stop left behind is removed before the next (`tidy_profiles` in `browsing.py`), and one page is read at a time. The links to the pages and what they said are in memory only, for at most 12 orders (`MAX_FOLLOWED` in `providers/order_pages.py`) |
| Screen picture, screen report, server status, preview | Beside the config | 2 MB | One file each, overwritten |
| A picture taken for Clank to read events from (the family calendar's Photo) | `event-photo.jpg`, beside the config, not tracked | 4 MB | One file, overwritten by the next; a JPEG the page has already made no more than 2,000 pixels across, refused if larger than 4 MB (`MAX_EVENT_PHOTO_BYTES` in `server.py`) |
| Photographs for a display's screensaver | The folder named by `photos_dir` (`photos/`, not tracked) | Whatever the person puts there | The server writes nothing to it: it lists at most 400 pictures of at most 25 MB each (`MAX_PHOTOS`, `MAX_PHOTO_BYTES` in `photos.py`) and hands them over as they are |
| A display's sleep mode and screensaver settings | That display's own browser storage (`clank-rest`) | Under 200 bytes | Two switches, two times of day and a number of minutes, overwritten |
| What a dashboard's widgets keep, and what a person has put in them | `dashboards/<name>.local.json`, not tracked | A few KB | One file per layout, overwritten; at most 512 KB (`MAX_LAYOUT_BYTES` in `dashboards.py`), and each widget caps what it adds. Goes to the trash with its dashboard |
| How each Pokemon Champions team is played, written by Clank or the person | The "My team" widget's `plans` setting, in the dashboard's companion file | A few KB | The companion file's own size limit; the widget shows the first 16 lines of a team's plan, 500 characters each (`PLAN_LINES`, `PLAN_LINE_LENGTH` in `client/widgets/champions.js`) |
| Pokemon Champions battles recorded on the battle widget (on no dashboard since 27 Nov 2026) | Its `battles` setting, in the dashboard's companion file | A few KB | The newest 200 (`BATTLES_KEPT` in `client/widgets/champions.js`), each a date, a result, a team's name and up to fourteen names; the layout file has its own size limit |
| The family's tasks (chores and routines) and the stars they earn | The tasks widget's `tasks` and `stars` settings, in the dashboard's companion file | A few KB | At most 80 tasks (`TASKS_KEPT` in `client/widgets/family-tasks.js`), each a title of 80 characters and a note of 200; each keeps what was done, skipped or taken away for 45 days, 90 records at most, plus the latest for each person (`LOG_DAYS`, `LOG_KEPT`); a chore done once and for all is dropped a week later (`DONE_KEPT_DAYS`). Stars are one number for each profile |
| The family's profiles, and what the calendar keeps about events | The family calendar's `profiles`, `off`, `show`, `calendarProfiles`, `eventProfiles` and `counting` settings, in the dashboard's companion file | A few KB | At most 12 profiles (`PROFILES_KEPT` in `client/widgets/family.js`), names of 24 characters; whose an event is for the 300 events last given to someone (`ASSIGNED_KEPT`), oldest dropped, and only where that differs from its calendar's own profile; at most 20 events counted down to (`COUNTING_KEPT`). An event deleted from the display takes its entries with it |
| The family's lists | The lists widget's `lists` setting, in the dashboard's companion file | Tens of KB at most | At most 12 lists (`LISTS_KEPT` in `client/widgets/family-lists.js`) of 200 items (`ITEMS_KEPT`, oldest dropped) and 12 sections each, every text up to 120 characters. The Google Tasks lists shown beside them are not kept here |
| The family's rewards | The rewards widget's `rewards` and `spent` settings, in the dashboard's companion file | A few KB | At most 40 rewards (`REWARDS_KEPT` in `client/widgets/family-rewards.js`) and the 30 redeemed last (`SPENT_KEPT`) |
| Graphs saved from the Graphs dashboard | The graph wall's `saved` setting, in the dashboard's companion file | Under 50 KB | The newest 60, by name only (`SAVED_KEPT` in `client/widgets/graphs.js`) |
| People and gift ideas on the Christmas list | Its `people` setting, in the dashboard's companion file | A few KB | At most 30 people (`PEOPLE_KEPT` in `client/widgets/gifts.js`) with at most 40 ideas each (`IDEAS_KEPT`), every text up to 120 characters, cut on each save |
| Meals on the family's meal plan, and its recipes | The meals widget's `menu`, `recipes` and `categories` settings, in the dashboard's companion file | Tens of KB at most | At most 300 dishes (`MENU_KEPT` in `client/widgets/family-meals.js`); one more than 21 days gone is dropped on each save unless it repeats (`MENU_DAYS`); at most 100 recipes (`RECIPES_KEPT`), oldest dropped; names of 80 characters and notes of 800 (`NOTES_LENGTH`); four kinds of meal |
| What is drawn and typed on a drawing board (the family calendar's whiteboard) | Its `marks` setting, in the dashboard's companion file | Up to about 340 KB as the file is written out | At most 400 marks and 12,000 points in all, oldest dropped first on each save, 800 points to a line and 120 letters to a piece of typing (`MAX_MARKS`, `MAX_POINTS`, `MAX_LINE_POINTS`, `MAX_WORDS` in `client/widgets/sketch.js`) |
| Games on the games dashboard: the game in progress and its records | Each game widget's hidden settings, in the dashboard's companion file | Under 2 KB | Fixed size: one board (at most 16 by 16 squares), a few counts and best scores, and the reaction test's last 5 times (`RECENT_REACTIONS` in `client/widgets/games.js`) |
| What Clank did in his free time, what interests him, and the subjects he may look into | `.cache/own-time.json` | Under 100 KB | One file, overwritten, 400 KB at most: the newest 60 things he left, 24 subjects, each forgotten after 60 days, and 60 struck out (`MAX_ENTRIES`, `MAX_TOPICS`, `MAX_NEVER`, `MAX_FILE_BYTES` in `own_time.py`). Each outing's folder is temporary and removed as it ends |
| Dashboards he made in his free time | `dashboards/clanks-*.json`, not tracked | A few KB each | One a week by himself, six outings a day by hand at most; one nobody keeps goes to the trash after 14 days (`UNKEPT_DAYS`) |
| What Clank remembers | `clank-notes.md` | A few KB | At most 80 lines, 1,500 characters to a line and 30,000 in all (`desk_display/memory.py`); past that something has to be forgotten first |
| Voice and wake models | `.cache/kokoro/`, `.cache/wake/`, `models/` | 360 MB | Fixed |
| Libraries and fonts for the display | `client/vendor/` | 1.9 MB (2,400 small icon files; the faces of the looks are 510 KB of it) | Fixed; tracked in the repository |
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
- Each fetch replaces the one before, in memory. There is no log of past values, except the few numbers a source asks to have kept (see History).
- The request log is where polling used to show up: thousands of lines an hour. Those lines are no longer written.

So ten-second scores cost network requests while someone is watching, and no disk at all.

## History

`desk_display/history.py` keeps the past of the few numbers worth keeping, in one SQLite file. These are its rules, so that the first tracker and the fiftieth cost about the same.

1. **Opt in per source.** A source keeps history only with `history = true`. Nothing is recorded by default. Such a source is read every `refresh_seconds` whether or not a display is looking, so its past has no holes; one marked `persist` (an API that charges) is not.
2. **Keep the number, not the reply.** The source names what to record: `history_fields = ["temperature", "cpu.percent"]`, each a path into its data, twelve at most. Only numbers are kept; true and false count as 1 and 0, which is how "the heating is on" becomes hours.
3. **Record changes, not polls.** A value is written only when it differs from the last one written, and a source is noted once a minute at most (`history_seconds`). A temperature that has not moved in an hour is one row.
4. **One store, with a hard cap.** `.cache/history.db`, 200 MB in all. Past the cap, the oldest tenth of the largest series goes, and again until it fits.
5. **Thin out as it ages.** Per series:

   | Age | What is kept |
   |---|---|
   | The last 24 hours | Every recorded change |
   | 1 to 30 days | One value per 5 minutes |
   | 30 days to a year | One value per hour |
   | Over a year | One value per day |

   A thinned value is the average over its stretch, weighted by how long each reading stood, so totals survive: a made-up furnace switched on and off for 400 days added up to within two minutes a day of the truth after thinning. Values over a year old are per day by the world's clock, not this computer's.
6. **Tidy with everything else.** Thinning and the cap run in the daily housekeeping.
7. **Stop when the disk is nearly full.** Under 10 GB free, nothing is written until there is room again (`watch_disk` in `housekeeping.py`, every minute). The Computer dashboard raises an alert under 20 GB.

Four hundred days of a thermostat (a temperature and whether the heating was on, read every minute) came to under 2 MB after thinning.

It is read through the server: `GET /api/history/<source>?field=<one of its fields>&since=&until=&step=` gives one averaged value per `step` seconds, at most 2,000 of them, and `GET /api/history` lists what is kept. Clank reads it with his `read_history` tool. Widgets read it the same way and never keep a past of their own. Today the thermostat (`house`) and this computer (`computer`) keep history.

## The budget, and how to see it

Each thing above has its own limit. Together, what Clank writes for himself (everything in `.cache/` he made, apart from the voice models) should stay under 1 GB; the daily housekeeping logs a warning if it does not. `GET /api/storage` gives the figures, and `tools/dev/services.sh status` prints them: his own files against the budget, snapshots and history against their limits, the disk's free space, and anything in `.cache/` that is not his.

That last part matters: a development session that downloads something large (training data for the wake phrase came to 7 GB) puts it in a folder of its own under `.cache/`, where the status report names it and its size until whoever made it deletes it. Clank never removes what he did not make.

## If the disk fills anyway

The cure for "the disk is full" on this computer has so far been things other than Clank: a game, a container system, an editor's cache. `docs/operations.md` records what happened when it filled. Clank's own share is small and bounded; look elsewhere first.
