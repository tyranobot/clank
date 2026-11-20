# Clank — a voice and touch desk display backed by Claude Code

This file describes the app as it is built today. It is read by Claude Code sessions working on the repo, including Clank himself: every voice request runs headless Claude Code in this folder.

## Goal

A screen on a desk (a tablet eventually; an iPhone for now) that:

- shows swipeable, always-current dashboards
- listens for voice and answers with speech and on-screen text
- lets Claude change what is on screen, or anything else in the project, when asked aloud ("add a countdown", "build a dashboard for X")

The project is meant to become a public GitHub repo, so nothing in the core may be locked to one OS. Do not use macOS-only pieces (`say`, mlx-whisper, launchd-only logic).

## What is built

| Area | State |
|---|---|
| Display server, dashboards, swipe | Working |
| Widgets, editable on screen | Working: 25 widget types |
| Data sources (JSON, RSS, iCal, git) | Working |
| Tap-to-talk with spoken replies | Working on a desktop browser; playback on iPhone still being confirmed |
| Voice edits to the project | Working: Clank has file tools in this repo |
| Restart button for code and config changes | Working |
| Long-term notes and conversation memory | Working |
| HTTPS access from a phone over Tailscale | Working |
| Wake word ("Hey Clank") | Not started |
| Fast path for simple commands without Claude | Not started |
| Android shell, installers, auto-start, README, licence | Not started |

## Architecture

```
Phone or tablet (thin client)          Computer (server)
-----------------------------          ----------------------------------------------
shell page: dashboards in frames  <--  display server (Starlette, desk_display/)
swipe, tap, hold to edit               serves client/, dashboards/, /api/data/<source>
talk button, conversation panel   -->  /api/voice/turn: ffmpeg -> Whisper (vLLM)
speaker                           <--    -> claude -p in this folder -> Kokoro speech
                                       WebSocket: pushes dashboard and client changes
```

- The client is a web page, installed to the phone's Home Screen so it runs full screen.
- The server binds to localhost. Phones reach it through `tailscale serve`, which supplies the HTTPS that browsers require for the microphone and the screen wake lock.
- The model runs at Anthropic; speech recognition and speech synthesis run on this computer.

## Layout of the repo

| Path | What it is |
|---|---|
| `desk_display/server.py` | Routes, WebSocket hub, client allow-list, restart endpoint |
| `desk_display/config.py` | Settings from `config.toml` with `config.local.toml` merged on top |
| `desk_display/dashboards.py` | Listing, validating, saving and trashing dashboard files |
| `desk_display/sources.py` | Source cache: when to refetch, what to keep on disk |
| `desk_display/providers/` | One module per source type: `web` (json), `news_feed` (rss), `calendar_feed` (ics), `calendar_bridge`, `git_branches` |
| `desk_display/voice.py` | A voice turn: recording in, transcript, reply and speech out |
| `desk_display/speech.py` | Speech engines: Kokoro and Piper |
| `desk_display/screen.py` | The picture and report of the screen that Clank reads |
| `desk_display/calendar_tools.py` | Clank's Google Calendar tools, served over MCP |
| `tools/google-calendar-bridge.gs` | The Apps Script the user deploys to let those tools reach the calendar |
| `client/index.html`, `client.js`, `client.css` | The shell: dashboard frames, dots, talk button, conversation panel, restart button |
| `client/board.html`, `board.js`, `board.css` | The widget board: grid, edit mode, settings forms, sheets |
| `client/widgets/*.js` | Widget types, loaded automatically |
| `client/dashboard.js`, `dashboard.css` | Helpers and base styles shared by boards and free-form pages |
| `client/palette.css` | Every colour in the client |
| `dashboards/*.json` | Dashboard layouts |
| `config.toml` | Tracked settings: server, sources, voice |
| `config.local.toml` | Git-ignored: secrets, location, repo paths, Tailscale addresses |
| `clank-notes.md` | Git-ignored: Clank's long-term notes |
| `screen.png`, `screen-state.json`, `server-status.json` | Git-ignored: what is on screen and what the server has loaded, for Clank |
| `.cache/` | Git-ignored: voice models, saved source data, the current conversation |

## Dashboards and widgets

- **Layouts**: `dashboards/<name>.json` is `{title, flavor, widgets: [{id, type, x, y, w, h, settings}]}` on a 12 x 8 grid. Saving the file updates every open screen in place. On-screen edits write the same file, so people and Claude customise the same thing. Widgets must not overlap.
- **Portrait**: narrow screens stack the widgets instead. Each widget may carry `portraitRows` and `portraitOrder`, which leave the grid layout alone.
- **Pages**: `dashboards/<name>.html` is free-form HTML shown as it is, for anything a grid cannot express.
- **Widget types**: each file in `client/widgets/` calls `registerWidget(type, definition)`. The contract is documented above that function in `client/board.js`. A widget lists its settings as fields and the settings form is generated from them. A widget fetches data with the `load` function from its context, which also makes the board show when that data was last refreshed. To add a type, add a file. For a one-off, use the `html` widget (sandboxed HTML, CSS and JavaScript stored in the layout).
- **Current types**: clock, moon, countdown, days-since, timer, weather, ticker, news, most-read, on-this-day, picture, hacker-news, earthquakes, headlines (any RSS feed), scores (ESPN scores and lines), odds (The Odds API), stock (Yahoo Finance quotes), calendar, branches, todo, note, html, iss, crew, launches.
- **On-screen editing**: press and hold for two seconds to enter edit mode. Drag a widget to move it, and onto another widget to swap the two; drag any corner to resize, and neighbours give way or fill in. Each widget has settings and remove buttons; the toolbar adds widgets and opens dashboard settings (name, colours, create, delete). Deleting moves the file to `dashboards/.trash/`.
- **Tap to maximise**: a tap on a widget fills the screen with it; lists then show up to 50 items. Buttons, form fields and anything marked `data-direct` respond in place instead.
- **Colours**: the Catppuccin palette, in `client/palette.css`, with four flavours (mocha, macchiato, frappe, latte) chosen per dashboard. Nothing else in the client writes a literal colour: use the palette names (`var(--mauve)`) or roles (`var(--accent)`, `var(--surface)`, `var(--muted)`).
- **No emoji** anywhere in the interface. Icons are drawn as SVG.

## Data sources

- `[sources.<name>]` in `config.toml` defines a source, served at `/api/data/<name>` and cached for `refresh_seconds`.
- `type` picks the provider: `json` (default), `rss`, `ics`, `calendar_bridge` (Google Calendar read live through the Apps Script bridge), `git_branches`. `kind` says what shape the data is, and widgets list sources by kind (`scoreboard`, `odds`, `feed`, `calendar`, `git_branches`, `quote`).
- URLs may contain `{placeholders}` filled from `[variables]`, plus `{year}`, `{month}`, `{day}`. A source may name `client_variables` a dashboard can send per request (the weather widget sends the device's location).
- `persist = true` keeps the last fetch on disk across restarts, for APIs that charge per request (The Odds API: 500 credits a month, 3 per fetch).
- `capture_headers` passes response headers along, e.g. quota counters.
- Providers may expose actions at `POST /api/data/<name>/actions/<action>`: `fetch` on a git source, `refresh` on JSON and calendar sources (the calendar widget's Refresh button).
- Adding a source is a config change, not a code change. It takes effect after a restart.

## Voice: Clank

- **Flow**: tap the talk button, speak, tap again. `client/client.js` posts the recording to `/api/voice/turn`. `desk_display/voice.py` converts it with ffmpeg, transcribes it at an OpenAI-compatible endpoint, runs `claude -p` in this folder, and speaks the reply a sentence at a time. The reply streams back as JSON lines.
- **What is spoken**: only Clank's first message and his last. Commentary between tool calls is dropped.
- **Conversation panel**: the exchange is shown in a panel that scrolls, stays open while it is in use or while Clank is waiting on a question, and has a close button. A tap on the talk button while he is working or speaking stops him and ends his work on the server.
- **Tools**: `Read`, `Edit`, `Write`, `Glob`, `Grep`, `WebSearch`, set in `[voice.brain]`. No shell. The only MCP servers are this project's own modules listed under `[voice.brain.mcp]`; the connectors on the user's Claude login are never loaded.
- **Google Calendar**: `desk_display/calendar_tools.py` gives Clank `list_events`, `create_event`, `update_event` and `delete_event`. They go through an Apps Script web app the user deploys once (`tools/google-calendar-bridge.gs`); its address is `calendar_bridge_url` in `config.local.toml` and never reaches Claude. He adds events freely and must get a spoken yes before changing or deleting one. That rule is an instruction to him, not something the code enforces. `config.local.toml` and `.cache/` are denied. Edits outside this folder are refused. Never add `--dangerously-skip-permissions`.
- **Seeing the screen**: `desk_display/screen.py` keeps two files beside the config for Clank to read. `screen-state.json` is what the device he is talking to reports about itself: each widget's place, heading and visible text, always current. `screen.png` is that dashboard drawn by a headless browser on this computer at the device's size; it is redrawn when the device changes dashboard, when a request starts and after a dashboard or client file changes, and takes a few seconds. `server-status.json` lists the sources the running server has loaded and which are failing. Settings are under `[screen]`.
- **Memory**: a conversation continues until 30 minutes of quiet and survives a server restart. Across conversations Clank knows only what is in files: this document, the repo, and `clank-notes.md`, which is shown to him when a conversation starts and which he adds to when told something worth keeping.
- **Model**: Claude Opus 5.5 (`claude-opus-5-5`), set as `model` in `[voice.brain]`.
- **Voice**: Kokoro, voice `am_michael`, set in `[voice.tts]`. Piper is the alternative engine.
- **Persona and rules**: the system prompt is in `config.toml` under `[voice.brain]`.

## Applying changes

- **Dashboards and client files** take effect at once. Screens reload themselves when client files change, waiting until Clank has finished speaking.
- **Python files and `config.toml`** need a server restart. When they have changed, a "Restart to apply changes" button appears at the bottom of every screen. Pressing it tries the new version in a separate process first and refuses to restart into one that would not start. The server never restarts itself; a person presses the button.
- **Git**: the user stages, commits and pushes by hand. Neither Clank nor any other session commits. Voice and on-screen edits show up as ordinary uncommitted changes.

## Running it on this computer

Three things have to be running. None of them starts by itself after a reboot yet.

```
# 1. The display server (from this folder)
uv run python -m desk_display

# 2. Whisper, from the vLLM install at ~/Desktop/vllm (it has the vllm[audio] extra)
VLLM_USE_FLASHINFER_SAMPLER=0 ~/Desktop/vllm/bin/vllm serve openai/whisper-large-v3-turbo \
    --host 127.0.0.1 --port 8011 --gpu-memory-utilization 0.3

# 3. A second, user-level Tailscale instance signed in to the personal tailnet,
#    serving the display over HTTPS
tailscaled --tun=userspace-networking --statedir=$HOME/.local/share/desk-display-tailscale \
    --socket=$HOME/.local/share/desk-display-tailscale/tailscaled.sock --port=0
tailscale --socket=$HOME/.local/share/desk-display-tailscale/tailscaled.sock serve --bg 8765
```

- `VLLM_USE_FLASHINFER_SAMPLER=0` is needed because this machine's CUDA 12.5 toolkit is too old to build that component.
- The system Tailscale stays on the work tailnet; the second instance is what the phone connects to.
- Start the server from a shell with no `CLAUDE*` variables set, or from outside a Claude Code session, so Clank's runs stand alone. `voice.py` also strips them.
- Voice models live in `.cache/kokoro` and `.cache/voices`. `config.toml` says where to get them.

## Safety constraints

- Clank answers to anyone in the room. Keep his tools to what `[voice.brain]` lists, keep secrets denied, and never give him a shell or let the server restart itself.
- Only devices listed in `allowed_clients` may connect. The tailnets involved have other people's devices on them and there are no logins.
- Bind to localhost and Tailscale addresses only; never a LAN-wide address.
- Change requests must come from the app's own pages: mutating routes check the request's origin.
- Secrets, addresses and personal details go in `config.local.toml` or `clank-notes.md`, never in tracked files. Clank must not ask for a secret to be spoken aloud.
- The README, when written, must state that each user needs their own Claude login. Sharing one subscription through the app is not allowed.

## Decisions

| Area | Choice | Why |
|---|---|---|
| Brain | `claude -p` with `--resume`, stream-json output | Uses the user's Claude Code login, no API key |
| Server | Python, Starlette, one codebase | Cross-platform |
| Speech-to-text | Whisper large-v3-turbo served by vLLM, behind an OpenAI-compatible URL | Local and fast; any compatible server can be swapped in by config |
| Text-to-speech | Kokoro by default, Piper as an option | Piper sounded unnatural to the user |
| Wake word | openWakeWord, phrase "Hey Clank" | Free, custom phrases, runs everywhere |
| Display | Web page; widgets on a grid, plus free-form HTML pages | Editable by touch and by Claude |
| Colours | Catppuccin | User's choice |
| Repo | `clank`, private, on the user's personal GitHub, not the work GitLab | User's choice |
| Auto-start | Thin per-OS installers (launchd, systemd, Task Scheduler) | Only OS-specific code in the repo |

## Hardware

Not yet bought. The iPhone, with the page added to its Home Screen, is the test client. Tablet shortlist, in order:

1. Refurbished Pixel Tablet with charging speaker dock, near $250.
2. Refurbished Samsung Galaxy Tab A11+, about $190.
3. Amazon Fire HD 10, about $70 on sale. Unverified: microphone from the web view, charge limiting.

The original plan put the server on a Mac mini. It currently runs on a Linux laptop.

## What is left

1. Confirm speech playback on the iPhone, with and without AirPods.
2. Fast path: simple commands matched locally with no Claude call.
3. Wake word: openWakeWord with a model trained for "Hey Clank". A web page can only listen while it is open and on screen.
4. Auto-start for the server, Whisper and the second Tailscale instance.
5. Android shell: WebView app with full screen, native microphone and wake word, kiosk mode.
6. README and installers for macOS, Linux and Windows.

## Open questions for the user

- Licence?
- Personal sources not connected: smart home, work items.
- Whether the server should move to the Mac mini.
