# How Clank works

Read the part that covers what you are changing. `CLAUDE.md` has the rules and the map; this has the mechanisms.

## The display

- **The shell** (`client/index.html`, `client.js`) keeps one frame per dashboard in a strip that swipes sideways, with a dock underneath: a dot per dashboard, the talk button, and the Restart button when one is needed. It holds a WebSocket to `/ws`, over which the server sends the dashboard list, alarms, and requests such as "show this dashboard".
- **Moving between dashboards**: swipe, and the strip snaps to the next one; tap a dot to jump; or slide a finger along the dots, which act as a scroll bar. While sliding, snapping is turned off (`#track.sliding`) so the dashboards follow the finger as one long page, the strip's length standing for all of them; on release it settles on the nearest.
- **The board** (`client/board.html`, `board.js`) draws one layout: the grid, the widgets, edit mode, the settings sheets. Each dashboard frame is a board, or a free-form page.
- **Editing on screen**: press and hold for two seconds to enter edit mode. Drag a widget to move it, onto another to swap them, a corner to resize. The toolbar adds widgets and opens dashboard settings. Every change is saved through `PUT /api/dashboards/<name>`, which validates the layout. The dashboard settings also list every dashboard with a handle to drag it to another place; the order is saved through `PUT /api/order` into `dashboards/.order.json` (a list of names), and dashboards not in it follow alphabetically. The shell never moves a dashboard's frame to reorder it, since that would reload it: each frame's place is set with the CSS `order` property.
- **What a layout's widgets keep** is not in the layout. `dashboards/<name>.local.json`, which git ignores, holds `{"widgets": {<id>: {<setting>: <value>}}}`. `GET /api/dashboards/<name>` lays it over the layout's settings (`read_layout` in `dashboards.py`), so a board never knows there are two files. When a board saves it names the settings that are its widgets' own (`personalSettings` in `board.js`: fields of type `hidden` or with `personal: true`), and `save_layout` writes those to the companion and the rest to the layout; a setting already in the companion stays there whoever saves. Tools write to it directly with `keep_local`. A dashboard's version, which tells displays to load it again, is the newer of the two files' times.
- **Tap to maximise**: a tap on a widget fills the screen with it and re-renders it with `maximized` true. Buttons, form fields and anything marked `data-direct` respond in place instead.
- **Pages of detail**: inside a maximised widget, a tap on an item opens a page over the widget (`detail(title, build)` in the widget's context; `openDetail` in `board.js`), with a Back button. Pages stack; one opened `{ live: true }` is built again whenever the widget redraws. The screen report gives the open page's text in place of the widget's. From a widget, `ask(text)` sends Clank a typed request through the shell (a `postMessage` of type `ask`), and `open(url)` opens a web link outside the display.
- **Drawing with taps**: `/board?name=...&snapshot=...&widget=<id>&tap=2,0` starts with that widget maximised, presses the listed things in turn (marks on a map count, after everything else), and writes along the bottom how many things on the result answer a tap. `&tab=<title>` draws one tab and `&<name>=<value>` draws with a value in place of the layout's own. Clank's `preview` and `tools/dev/look.py` use it.
- **Checking a drawing**: a board being drawn also inspects itself (`inspect()` in `board.js`: nothing drawn, only a message, too wide, how much is below a tile's edge, small text, cut-off text, small things to tap) and sends what it finds to `PUT /api/checks/<name>`. `preview` and `look.py` read it back and return it with the picture.
- **What is picked, and going elsewhere**: a board keeps `picks` (topic to value) for its widgets: `pick()` sets one and redraws every widget that read it with `picked()`. `go()` posts `show` to the shell, which swipes to the dashboard and posts `arrive` to its frame with the widget to fill the screen, the tab and the values to pick; `POST /api/show` carries the same from Clank.
- **Tabs and values**: a layout's `tabs` (titles, or `{title, when}`) split its widgets by their `tab`; only the tab in view is mounted. `values` fill `{name}` in widget settings (only names the layout declares) and are the starting picks. `followMoment()` opens the first tab whose `when` holds against a source's data, checked when that source changes and every minute, and leaves a hand-picked tab alone for ten minutes.
- **Upright displays** stack the widgets in one column. There a widget is moved by its round grip, so that the column can still be scrolled.
- **Keeping the screen on**: the Screen Wake Lock API on a secure page; the Android app keeps it on itself.
- **Taking a change at once**: the server tells displays two versions, the shell's own files and the dashboards' files (`shell_version`, `board_version`). When only the second changes (a widget, the board, the kit), the shell loads its dashboards again straight away, the one in view first and the rest 400 ms apart, each put back with the widget that filled the screen and its tab; the conversation and his speech, which live in the shell, are not disturbed. Each board reports which version of the code it was built from and when it last took a layout, so the server can say whether the display is showing the files as they are now (`GET /api/display-ready`, `up_to_date` in `screen-state.json`, and Clank's `display_ready` tool, which waits for it).
- **Reloading**: when one of the shell's own files changes (`index.html`, `client.js`, `client.css`, the palette or the typeface), displays reload themselves whole, waiting until Clank has finished speaking. When the server restarts, they reload too.
- **Data held by the board**: `board.js` keeps what each source last returned (`sourceData`), so a widget that is redrawn, by a tap that maximises it for one, has its data at once, and widgets sharing a source share one request. A copy more than three seconds old is checked again in the background. A widget's own `refresh(seconds, ...)` timer is now the fallback; new data normally arrives by the server's notice. An action such as Refresh drops the held copy.
- **The kit** (`client/kit.js`): what widgets are built from. `icon()` and `sparkline()` are plain functions; `number()`, `chart()` and `notice()` come from a widget's context because they remember things between drawings (the same node must come back for a number to roll). The libraries are in `client/vendor/` and served from here: NumberFlow as a module that defines `<number-flow>`, uPlot fetched only by a dashboard that draws a chart, Lucide's icons as one small file each (shown through a CSS mask, so they take the text colour), and Inter (`type.css`). An empty widget body shows a shimmer by CSS alone; a widget whose data is three refresh periods old is marked out of date by the board.
- **Charts read with a finger** (`chart()` in `client/kit.js`): uPlot follows a mouse by itself but hears nothing from a dragged finger, so the kit moves its cursor from pointer events, and shows the time and each series' value beside the line. Only where the chart has room: on a tile a touch scrolls or opens the widget. Up-and-down touches are left to the page.
- **Maps** (`map()` in `client/kit.js`): MapLibre, kept in `client/vendor/`, drawing OpenFreeMap's vector tiles of OpenStreetMap in the flavour's colours (`mapStyle()` builds the style from the palette). The tiles and the lettering are the one thing the display fetches from another site by itself; they need no key. A widget hands over lines and marks and the map keeps them as two layers, so an update moves the marks without redrawing the map. A press finds the nearest mark within a finger's width. A map is only made while its dashboard is in view, and is let go thirty seconds after the dashboard leaves, because each holds a drawing surface on the graphics chip. MapLibre was chosen by timing it on the tablet against Cesium: 90 frames a second moving against about 30. The headless browser that draws Clank's pictures needs `--enable-unsafe-swiftshader` in `[screen]` to draw a map at all.
- **Staying smooth on the tablet**: each of these was measured on the tablet, which is far slower than the simulation in a desktop browser suggests. The shell keeps drawn only the dashboard in view and the one on each side; the rest stay loaded and current but hidden (`restFarFrames()` in `client.js`). A dashboard swiped into view catches up on the redraws it missed once it has arrived, not when its first sliver shows (`onScreenChange` in `dashboard.js`). The glow behind the widgets holds still: drifting, it stalled the tablet for a quarter of a second several times a second. A widget filling the screen eases in by a short CSS animation; the browser's view transitions drew fewer than half the frames. The rule that follows: no endless animation on anything large, and nothing that makes the browser picture the whole page.
- **His voice, on or off**: the speaker button in the dock turns Clank's voice off for that display and on again; the choice is kept in the display's own storage. Off, the display sends `quiet=1` with each request (in the query of `/api/voice/turn`, and in the `view` message on `/ws/listen`), the server makes no speech for it and tells Clank his reply will be read, not heard. Turning it off while he is talking stops the speech at once and leaves his work running. A tap on the talk button still stops everything, work included.
- **Dimming after dark**: the shell asks `/api/ambient` every five minutes. `desk_display/sun.py` works out sunrise and sunset from the config's latitude and longitude (by the clock, 9 pm to 7 am, without one), and `night_dim` under `[display]` says how far to dim. A veil is laid over the display, and lifted for two minutes by any touch, by Clank listening or talking, and by a ringing alarm.
- **Where the device is**: `devicePosition()` in `dashboard.js` asks the browser, rounds the answer to about a kilometre and keeps it for ten minutes, so widgets that ask together ask once. `placeFor(settings)` turns a widget's "place" setting into the values to send with a request, and `PLACE_SETTING` is that setting. A source that lists `latitude` and `longitude` under `client_variables` is then fetched for that place, and falls back to `[variables]` when the device will not say. In the Android app the page only gets a position because the app holds the location permission and grants it to the display's own address.
- **Reporting back**: a board tells the server what it is showing every few seconds (`PUT /api/screen/<name>`), and script errors on a display are posted to `/api/client-log`. Each display also counts its own stalls (the browser's long tasks) while a dashboard is on screen and posts them to `/api/pace` once a minute when there were any; the latest for each display and dashboard is `display_pace` in `server-status.json`. All of it ends up where Clank can read it (see "What Clank sees").

## Data sources

`desk_display/sources.py` holds the cache; `desk_display/providers/` has one module per `type`.

| Type | Module | What it reads |
|---|---|---|
| `json` (default) | `web.py` | Any JSON address |
| `rss` | `news_feed.py` | Any RSS or Atom feed, as `{items: [...]}` |
| `ics` | `calendar_feed.py` | An iCal address |
| `calendar_bridge` | `calendar_bridge.py` | Google Calendar, live, through `tools/google-calendar-bridge.gs` |
| `mail_bridge` | `mail_bridge.py` | Recent Gmail matching a search, through `tools/google-mail-bridge.gs` |
| `spotify` | `spotify.py` | What is playing on the person's Spotify and their devices (`what = "player"`), their playlists (`what = "playlists"`), or the songs played lately (`what = "recent"`); its actions control playback |
| `git_branches` | `git_branches.py` | Local repositories compared with a base branch |
| `mcp` | `mcp_tool.py` | The result of one tool call on a remote MCP server (`server` or `url`, `tool`, optional `arguments` with `{placeholders}`, `headers`, `select`); a declared action may call a tool |
| `page` | `page.py` | A web page with no API, read with CSS selectors (`rows`, `fields`) into `{rows: [...]}` |
| `bluesky` | `bluesky.py` | The posts of a public Bluesky feed (`feed`) or of one account (`actor`), as headlines; `skip` and `trim` tidy them. No key |
| `combine` | `combine.py` | Other sources served as one (`sources`), reshaped with `select` |
| `computer` | `computer.py` | The health of the computer the server runs on, through psutil: processor, memory, disks, network, the busiest programs, and whether named `services` on this computer are answering. Its first read starts a sampler that keeps the last two hours in memory for charts |

- **JSON sources can do more than GET**: `body` (sent by POST, for GraphQL and the like), `headers`, `pages` (several pages joined) and `select` (a JMESPath expression that shapes the reply on the server). `web.py` has each.
- **Declared actions**: a source may list requests that change something under `[sources.<name>.actions.<action>]` (`method`, `url`, `body`, `headers`, `params`). A widget runs one through `POST /api/data/<name>/actions/<action>`, which only the app's own pages may call; Clank has no tool that does. A value bound for the address must match the plain pattern client variables do; free text may only go in the body. One declared in `config.toml`, which Clank can edit, is refused unless its address resolves to the public internet; one in `config.local.toml`, which only a person can edit, may reach this computer or the home network (`actions_by_hand`, worked out in `config.py`).
- **Known MCP servers**: `[mcp_servers.<name>]` gives a remote server a name, a `url` and a line `about` it. One in `config.toml` must be public and is sent no headers. One a person lists in `config.local.toml` may have `headers` (a token) and `tools` (the tools that change things which they allow); `config.py` works out which is which (`by_hand`) and tells each source that names a `server` where it is. Clank reaches them through `mcp_servers`, `mcp_list_tools` and `mcp_call_tool`, which fill in the headers without showing them and, on a server a person signed in to, refuse any tool the server does not mark as read-only unless it is in `tools`. A button's action on such a server may only call a tool in `tools`.
- **Answer at once.** A request for a source is answered from whatever copy is held, in about a millisecond. If that copy has gone stale it is fetched again in the background. Only a source with nothing yet to serve makes the caller wait.
- **Keep watched sources fresh.** A source somebody asked for lately (within two minutes, or two and a half of its refresh periods if that is longer) is fetched again each time it goes stale, by `keep_warm`, for as long as it is being watched. A source is never fetched more often than its `refresh_seconds`, and one marked `persist` only when asked, because those are the APIs that charge.
- **Tell the displays.** After each background fetch the server sends `{"type": "source", "name", "fetched_at", "changed"}` over `/ws`. The shell passes it to every dashboard frame; a board that holds that source fetches the new data and redraws the widgets that use it, or, if nothing changed, only moves their "Refreshed" time on.
- A failed fetch is retried after a minute and the last good copy keeps being served.
- Replies over 2 KB are sent compressed; a scoreboard shrinks from 236 KB to 21 KB.
- `{placeholders}` in a URL are filled from `[variables]`, plus `{year}`, `{month}`, `{day}`. `client_variables` names the ones a widget may send per request (`load(source, {symbol: "AAPL"})`); each distinct set is cached apart.
- `persist = true` keeps the last fetch on disk across restarts, for APIs that charge per request. `capture_headers` passes response headers along (quota counters).
- A provider may offer actions at `POST /api/data/<name>/actions/<action>`: `refresh` on most, `fetch` on git sources.
- **Reloading without a restart**: `POST /api/sources/reload` re-reads the config and takes up `[sources]` and `[variables]` only. If nothing else in the config changed, the Restart button stays hidden.
- To add a source type, add a module with a `Provider(key=..., fetch=..., actions=...)` and register it in `providers/__init__.py`.

## A voice turn

`desk_display/voice.py`. A recording goes in; events come out as JSON lines: `transcript`, `text` deltas, `audio` (one WAV per sentence, base64), then `done`, or a single `error`.

1. ffmpeg converts whatever the browser recorded to 16 kHz mono WAV.
2. A recording too short or too quiet to hold speech is dropped before transcription, because Whisper invents words for silence.
3. The words are transcribed at the OpenAI-compatible address under `[voice.stt]`.
4. `claude -p` runs in this folder with `--resume` (the conversation continues until 30 minutes of quiet, and survives a server restart through `.cache/voice-session.json`), `--strict-mcp-config`, the tools and deny rules from `[voice.brain]`, and the system prompt appended. The message is prefixed with the time, the dashboard on screen, and, at the start of a conversation, Clank's notes.
5. Only Clank's first message and his last are passed on and spoken; commentary between tool calls is dropped. Each finished sentence is synthesised at once.
6. Each time he uses a tool, an `activity` event says what he has started doing in a few plain words ("Drawing a preview", "Writing the gold widget"). `ACTIVITIES` in `voice.py` maps each tool to its phrase; a new tool needs a line there or it shows as "Working".
7. While he works in silence, a `working` event is sent every five seconds so the connection is not dropped.
8. When the reply is complete the exchange (what was heard, what he replied) is added to the conversation kept in `.cache/voice-session.json`, and `done` is sent.

**Showing that he is working.** From the moment a request is his until `done`, the shell shows a pill in the dock with the latest activity and the time elapsed, whether or not the panel is open, and the same line in the panel under his first words. After a job of eight seconds or more the pill says "Done in 1:24" for a few seconds.

**The conversation.** `GET /api/voice/conversation` returns the exchanges of the conversation in progress and when it will be forgotten, which is the moment Clank can no longer continue it: `idle_reset_seconds` after the last exchange. The conversation button in the dock opens the panel with all of it and the box to type in, so an exchange can be read again or carried on, by typing or by voice, after the panel was closed. At most 40 exchanges are kept.

Closing the stream stops the turn, Claude included, which is how a tap on the talk button stops him. One turn runs at a time.

**Typed turns.** For when nobody can speak or listen, the keyboard button in the dock opens the conversation panel at the top of the screen (clear of the on-screen keyboard) with a box to type in. What is typed is posted to `/api/voice/text` and goes through the same turn with steps 1 to 3 skipped and no speech made: the events are the same, without `audio`. Clank is told in the message's context that the request was typed and his reply will be read, not heard. While the panel is in typing mode, a reply that ends with a question does not start listening aloud.

## Hands-free listening

`desk_display/wake.py`, `/ws/listen` in `server.py`, "Hands-free" in `client/client.js`, `client/ear-worklet.js`.

- A display with `[voice.wake]` on keeps its microphone open and sends 16 kHz 16-bit sound in tenth-of-a-second pieces over its own WebSocket. The sound is only examined on the server, and nothing is kept unless the phrase is heard.
- Each connection has an `Ear` in one of three states: `waiting` (spotting the phrase), `capturing` (keeping a request), `deaf` (Clank is working or talking, so he cannot wake himself).
- **The phrase** is recognised the openWakeWord way: two general models turn the last two seconds into features and a small model trained for "Hey Clank" (`models/hey-clank.onnx`) scores them about ten times a second. Two looks in a row over `threshold` count as heard. A different phrase needs a model trained for it (`tools/wake-training/`).
- **Where the request ends**: when the speaker stops. Either a speech detector (Silero) hears quiet, or only sound much fainter than their voice is left, which is how a request ends with a television on. The two seconds before the phrase was recognised are kept, because recognition lags the words.
- **False wakes**: a request begun by the phrase is dropped before it reaches Claude unless the words heard start with something like "Hey Clank" (`WAKE_WORDS` in `server.py`, loose on purpose because Whisper mishears the name). A false wake costs a chime and nothing more.
- **Events** to the display: `wake`, `heard` (the request has ended), `nothing` (no request followed, or a false wake), then the events of an ordinary voice turn.
- **Messages** from the display: `view` (which dashboard, how big), `listen` (take a request now with no phrase: a tap, or Clank's reply ended with a question), `stop`, `cancel`, `resume` (the reply has been heard out).
- A browser only opens a microphone it has been allowed, so on a new device in a browser the first request must be a tapped one. Inside the Android app the app holds the permission.
- `debug = true` logs each display's microphone level every ten seconds and lets `/api/wake/recent` (this computer only) save the last half minute it sent to `.cache/logs/`.

## What Clank sees

`desk_display/screen.py` keeps three files beside the config.

- `screen-state.json`: what the device he is talking to reports about itself, widget by widget, including any error text. Always current.
- `screen.png`: that dashboard drawn by a headless browser on this computer at the device's size. Redrawn when the device changes dashboard, when a request starts, and after a dashboard or client file changes. It takes a few seconds, so he reads the report first.
- `server-status.json`: when the server started, the sources it has loaded, which are failing and why, and the latest problems displays have reported (script errors with file and line).

`preview.png` is whatever he last drew himself with the `preview` tool.

## Clank's tools

Each is a Python module that serves tools over MCP on stdio. Claude Code starts it for the length of a request, as listed under `[voice.brain.mcp]`; a table with a `url` there is a remote MCP server instead. The modules that need the running server call its HTTP routes on localhost. A tool that fails raises a `ToolError` subclass, so that its message reaches Clank instead of a bare "tool failed".

- **`workshop_tools.py`**: `probe_url` (GET, or POST with a body, and a `select` to try), `probe_page`, `mcp_servers`, `list_sources`, `read_source`, `reload_sources`, `check_dashboard`, `preview`, `show_dashboard`, `order_dashboards`, `delete_dashboard`, `list_save_points`, `restore_save_point`, `mcp_list_tools`, `mcp_call_tool`. The ones that try outside addresses resolve the host and refuse anything that is not a public address, and cannot fill in `{placeholders}` from the config.
- **`calendar_tools.py`**: `list_events`, `create_event`, `update_event`, `delete_event`, through the calendar bridge. The bridge's address works like a password and never reaches Claude. The spoken yes before changing or deleting is an instruction to him; the code does not enforce it.
- **`alarm_tools.py`**: `set_alarm`, `set_timer`, `list_alarms`, `cancel_alarm`, `stop_alarm`.
- **`tablet_tools.py`**: `list_apps`, `open_app`, `open_link` (in a named app when asked), `link_apps`, `search_app`, and inside streaming apps and the everyday apps `Hands.java` lists `look_in_app`, `tap_in_app`, `type_in_app`, `scroll_in_app`, `back_in_app`; `come_back` puts the display in front again.
- **`spotify_tools.py`**: `now_playing`, `devices`, `play`, `pause`, `skip`, `move_to`, `set_volume`, `search`, `my_playlists`, `recently_played`. They read the `spotify` source and run its actions, the same ones the widgets use.

## Save points and undo

`desk_display/savepoints.py`. As each voice request starts, the dashboards, the widget scripts and `config.toml` are copied to `.cache/savepoints/<time>/`, unless nothing has changed since the last copy. The last 30 are kept. `restore_save_point` puts everything back as it was, saving the state being left first so that the undo can itself be undone; dashboards made since go to the trash folder. Clank cannot read `.cache/`, so he lists and restores through his tools.

## Alarms and timers

`desk_display/alarms.py`. Clank keeps his own rather than using another app's.

- The server holds them in `.cache/alarms.json`, so they survive a display reloading and a restart. A loop checks the clock every second.
- When one comes due it is marked as ringing and every display is told over `/ws`. The display shows a full-screen Stop and Snooze and plays a tone, which pauses while Clank is listening or talking so that "Hey Clank, stop" can be heard.
- A repeating alarm (`daily`, `weekdays`, `weekends`) moves to its next occurrence when stopped. Snooze makes a one-off copy. An unanswered alarm gives up after ten minutes. One that came due while the server was off rings if it is less than ten minutes late.
- A timer is an alarm set a length of time from now.

## Alerts

`desk_display/alerts.py`; the shape of a rule is the comment at its top. A layout's `alerts` say what the dashboard wants a person told about while they are not looking at it.

- **Watching.** A loop looks every 15 seconds. It reads each source an alert names through the source cache, as a display would, which is also what keeps those sources fresh with no display showing them. A source marked `persist` is refused, since watching would fetch it day and night. No model takes part.
- **Silent.** An alert is shown and nothing more. It plays no sound, makes no speech and opens no conversation: Clank speaks only when a person has spoken to him.
- **Raising.** A rule is raised on a change, never on a state: a condition becoming so, a thing joining a list, an item's time coming near, a value changing. The first look after a start only learns how things stand. Each rule rests for a while after being raised (`rest_minutes`).
- **On the displays.** The server sends `{type: "alerts", open, raised}` over `/ws`. The shell rings the dot of every dashboard with an open alert, shows a banner for `banner` and `switch`, and for `switch` goes to the dashboard if nobody has touched the display for two minutes and Clank is not busy, coming back after a minute and a half unless it is touched. In use, a switch is only a banner. A person arriving at a dashboard, or touching the display while on it, tells the server its alerts were seen (`POST /api/alerts/seen`); the display arriving by itself does not.
- **Changing them.** The Alerts button in a board's edit mode lists every dashboard's alerts with how loud each is, pauses them all, removes one, or shows a sample. The loudness is written into the layout (`PUT /api/alerts/<dashboard>/<id>`), so the layout stays the one record. Clank writes new ones into layouts and checks them with `try_alert`.
- What was raised is kept in memory only (the last 30) and listed for Clank in `server-status.json`, with any rule that cannot be watched.

## Email

The `mail` source lists recent mail matching the Gmail search in `[sources.mail]` (as shipped: important or starred, from the last week, not promotions and the like). The bridge script holds read-only Gmail permission and returns each conversation's sender, subject and the short preview Gmail shows in the inbox. That list is the source's data.

A display can also show one conversation in full. Filling the screen, a row of the mail widget is tapped and the widget runs the source's `read` action with that conversation's id; the bridge returns the text of its newest ten messages (plain words only: no pictures, attachments or live links, 20,000 characters each at most) and the server passes it straight to the display that asked. It is never held, never written to disk and not part of `/api/data/mail`. Clank has no tool that runs a source's actions, and the widget marks the text `data-unreported`, which keeps it out of the screen report he reads, so the whole of an email does not reach him. A bridge deployed before this was added answers "Unknown action", which the widget shows as a request to update it.

Clank can read that list aloud with `read_source`. Email text is written by strangers and reaches him through that source and through `screen-state.json`; his prompt tells him to report it and never act on it. That is an instruction, not something the code enforces, which is why the bridge is read-only and what reaches him is limited to previews.

## Spotify

`desk_display/spotify.py` holds one Spotify account and asks Spotify's Web API as that person. Spotify's servers know every device signed in to the account and can start, stop and move the music between them, so the tablet's Spotify app is only one device among them; nothing is controlled through the tablet.

- **Sign-in** is the authorization code flow with PKCE, which has no client secret. `GET /api/spotify/login` sends a browser on this computer to Spotify; Spotify sends it back to `/api/spotify/callback` on `127.0.0.1`, the only plain-http address it allows, so the sign-in cannot be started or finished from another device. The tokens are kept in `.cache/spotify-account.json`, which Clank cannot read. The client ID is `spotify_client_id` under `[variables]`. A refresh token lasts six months; after that the source says to sign in again.
- **Reading** is the `spotify` source (what is playing, where, and the devices awake, every five seconds while a display shows it) `spotify_playlists`, and `spotify_recent` (the songs played lately; it needs a sign-in made after it was added, and says so until then). Before the sign-in they return `{connected: false, why}` rather than failing, so the widgets can say what to do.
- **Control** is the source's actions (`play`, `pause`, `next`, `previous`, `transfer`, `volume`, `seek`, `shuffle`, `repeat`, `search`), through the ordinary action route with its origin check. The widgets and Clank's tools both use them. A device is named by its id or by part of its name. Only Spotify addresses of the form `spotify:<kind>:<id>` are played. The `spotify-search` widget runs `search` with what was typed and plays the result that is tapped.
- **What Spotify allows a personal app** (since February 2026): the account that registered it must have Premium, five people at most may sign in, and a search returns ten results at most. Every playback route is still open.

Names of songs, playlists and devices are text from outside, shown and said only.

## The tablet's other apps

`android/` is a small Android app that shows the display in a WebView and gives the page `window.ClankShell` (`listApps`, `openApp`, `openLink`, `openLinkIn`, `linkApps`, `searchApp`, `version`). A web page in a browser cannot do any of that.

- Clank's tool posts to `/api/shell`; the server sends a `shell` message to every display over `/ws` and waits up to six seconds; a display that has `ClankShell` does it and posts the result to `/api/shell/answer`. A display in a browser stays silent, so the tool learns that nothing answered.
- Going straight to a show starts with links. Android by itself often hands a streaming service's link to the browser; `openLinkIn` sends it to the service's app, `linkApps` says beforehand whether any app claims a link (nothing is opened), and `searchApp` opens an app on its own search results when no link can be found. The method Clank follows is the tablet tools' instructions.
- Where no link reaches (a live channel in Hulu), Clank finishes by hand. The app holds an accessibility service, `Hands.java`, which lists what is on screen as numbered labels and presses one by its number. Its limits are in that file, where nothing said to Clank can change them: it acts only while one of a fixed list of video streaming apps is in front, will not press a label that buys, rents, subscribes or signs out or that shows a price, and never reads or fills a password field. It is off until the person turns it on in Android's accessibility settings. The service does not go through the page: it asks the server for work itself (`GET /api/shell/next`, which waits up to 25 seconds for a request) and answers at `/api/shell/answer`, and while it has asked in the last 45 seconds the server sends it every tablet request, opening apps included. The page was tried first and failed: twice, with a film playing full screen in front, Android stopped the page and the tablet went silent until the app was reopened.
- A game draws its whole screen itself, so there is nothing for the service to list. In the one game in `WATCHED` (Pokemon Champions) it can take a picture of the screen (`app_picture`) and touch a point or slide between two (`app_touch`), each given as a share of the screen. `open_game`, `look_at_game`, `press_in_game` and `slide_in_game` in `tablet_tools.py` hand Clank each picture directly, and he presses by saying where in the picture, from 0 to 1000 across and down; he finds the person's team, reads it and writes it into the Champions dashboard. One request may touch 60 times. `watch_game` is the other route: it takes a picture every few seconds while the person goes through their team themselves, until they come back to the display or three minutes pass, and leaves the last 24 as `game-look-<n>.jpg`.
- Help during a battle is given without leaving the game. While a `WATCHED` app is in front the service keeps a small round button over it (an accessibility overlay, which needs no other permission), and takes it away within a second or two of any other app coming to the front. A tap opens a panel over the right of the screen: `client/overlay.html`, which shows one tab of a dashboard in a frame and stands in for the shell, sending a widget's request to Clank as a typed one, showing his reply along the top, and loading the frame again when the dashboard's file changes. Opened with no opponent filled in, it asks him to scout at once. Over a video streaming app the button opens the same page narrower and with `choose=1`: the sports dashboard, and a list of all the others, the one last chosen kept in the panel's own storage. The button and panel are hidden for the moment a picture is taken or a touch is sent, so pictures show the game alone and touches land on it.
- Once another app is in front, the display is in the background and cannot hear the wake phrase until the person returns to it.
- The app only shows the display's own address; any other link opens outside. It grants the microphone to that address alone.

## Housekeeping

`desk_display/housekeeping.py` runs when the server starts and once a day: it trims overgrown logs, empties the dashboard trash of anything older than 30 days, clears the headless browser's profiles when they grow large, and deletes old wake-phrase recordings. It also keeps routine requests (source data, client files, screen reports) out of the access log, which is what used to fill it. `docs/storage.md` lists everything written to disk and its limit.

## Routes

| Route | For |
|---|---|
| `GET /`, `/board`, `/dashboards/<name>`, `/client/...` | The shell, a board, a free-form page, client files |
| `GET /api/dashboards`; `GET`, `PUT`, `DELETE /api/dashboards/<name>` | The list; one layout: read (with what its widgets keep laid over it), save (each setting to the layout or to its companion file), trash (both) |
| `GET /api/sources`, `POST /api/sources/reload` | Loaded sources; take up `[sources]` and `[variables]` |
| `GET /api/data/<name>`, `POST /api/data/<name>/actions/<action>` | A source's data; a provider action |
| `GET /api/widgets` | The widget scripts to load |
| `PUT /api/order` | Put the dashboards in a new order: `{order: [names]}` |
| `GET`, `PUT /api/alerts`; `PUT`, `DELETE /api/alerts/<dashboard>/<id>`; `POST .../try`; `POST /api/alerts/seen` | Every alert with what is open and what was raised lately, and pausing them all; one alert's loudness, or removing it; how it stands now, or a sample on the displays; a dashboard was looked at |
| `POST /api/show` | Bring a dashboard into view, optionally with one widget filling the screen |
| `GET`, `POST /api/alarms`; `POST /api/alarms/stop`; `DELETE /api/alarms/<id>` | Alarms and timers |
| `GET /api/spotify/login`, `GET /api/spotify/callback` | Signing in to Spotify, from a browser on this computer only |
| `POST /api/shell`, `GET /api/shell/next`, `POST /api/shell/answer`, `GET /clank.apk` | Requests to the tablet, the tablet app's service asking for them, its answers; the Android app to download |
| `GET /api/ambient` | Whether it is dark, and how far displays should dim |
| `GET /api/voice`, `POST /api/voice/turn`, `POST /api/voice/text`, `GET /api/voice/conversation` | Whether voice is on; one tapped voice turn; one typed, silent turn; the conversation in progress |
| `WS /ws`, `WS /ws/listen` | Pushes to displays; a display's open microphone |
| `POST /api/restart` | The Restart button |
| `PUT /api/screen/<name>`, `POST /api/client-log`, `POST /api/pace` | What a display reports about itself |
| `GET`, `PUT /api/checks/<name>` | What the latest drawing of a dashboard found wrong with it |
| `GET /api/wake/recent` | Debugging the wake phrase (this computer only) |
| `GET /api/wait` | Holds a page being photographed until its widgets have data |

Every route that changes something reads its body with `read_json_body`, which refuses requests from other origins. `ClientFilter` refuses any address not in `allowed_clients`.
