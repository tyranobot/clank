# Desk Display — voice + touch dashboard backed by Claude Code

Handoff brief from the planning conversation. Read this first, then start at "Build order".

## Goal

A tablet on a desk (carryable around the house) that:

- shows swipeable, always-current dashboards
- listens for voice and responds with speech plus on-screen visuals
- lets Claude redesign what is on screen in response to voice ("add a countdown", "make the calendar bigger", "build a dashboard for X")

The Mac mini is the brain. The tablet is a thin client. The project will become a public GitHub repo, so nothing may be locked to one OS.

## Architecture

```
Tablet (thin client)                Mac mini (server)
--------------------                -----------------------------
full-screen web canvas   <--WS-->   display server (serves dashboards, pushes updates)
mic / speaker            <--WS-->   audio pipeline: VAD -> STT -> Claude -> TTS
swipe / tap input                   claude -p (headless Claude Code, user's own login)
                                    dashboards/ (files, tracked in git)
```

- Client is a web page. Phase 1 runs in any browser; later it is wrapped in a thin native Android shell (WebView + mic + wake word + kiosk/dedicated-device mode).
- Tablet reaches the Mac mini over the LAN, and over Tailscale away from home. Tailscale also supplies the HTTPS origin browsers require for mic access.

## Decisions already made

| Area | Choice | Why |
|---|---|---|
| Brain | `claude -p "<text>" --continue --output-format stream-json` | Uses existing Claude Code subscription, no API key. Move to the Claude Agent SDK if per-turn startup latency hurts. |
| Server language | Python, one codebase | Cross-platform |
| Wake word | openWakeWord | Free, custom phrases, runs everywhere |
| Speech-to-text | faster-whisper or whisper.cpp | Local, cross-platform; optional Metal/CUDA acceleration |
| Text-to-speech | Piper | Local, cross-platform; speak sentence by sentence as output streams |
| Display | HTML/SVG/canvas pushed over WebSocket | Lets Claude draw anything per answer |
| Dashboards | One file each under `dashboards/`, committed to git | Voice edits persist; "undo that" = git revert |
| Auto-start | Thin per-OS installers (launchd / systemd / Task Scheduler) | Only OS-specific code in the repo |
| Wake phrase | "Hey Clank" | User's choice |
| Data sources | JSON endpoints listed under `[sources.*]` in `config.toml`, fetched and cached by the server, read by dashboards at `/api/data/<name>` | Adding a source is a config change, not a code change |
| Dashboard content | Claude's choice: whatever is interesting or fun given what is going on in the world | User's instruction |
| Repo | `clank`, private, on the user's personal GitHub (not the work GitLab) | User's choice |

Do NOT use macOS-only pieces in the core (`say`, mlx-whisper, launchd-only logic).

## Interaction model

- **Swipe**: left/right between dashboards. Handled entirely on the client, instant.
- **Voice, answer**: a card slides over the current dashboard, reply is spoken, card fades or is swiped away. Nothing is saved.
- **Voice, edit**: Claude rewrites a dashboard file; server pushes the new version; change persists.
- **Fast path**: simple commands (next dashboard, set a timer, dim the screen) are matched locally with no Claude call.
- **Feedback**: listening animation and live transcript appear immediately; replies and visuals stream in.

## How dashboards are built (as implemented)

- **Layouts**: `dashboards/<name>.json` is a 12 x 8 grid of widgets: `{title, widgets: [{id, type, x, y, w, h, settings}]}`. Editing the file updates every open screen in place. The same file is written when someone rearranges, resizes, adds, removes or configures widgets on screen (the ✎ button), so both sides customise the same thing.
- **Pages**: `dashboards/<name>.html` is free-form HTML shown as it is, for anything a grid of widgets cannot express.
- **Widgets**: `client/widgets/*.js`, loaded automatically. Each calls `registerWidget(type, definition)`; the contract is documented above that function in `client/board.js`. A widget declares its settings as a list of fields and the settings form is generated from it. To add a widget type, add a file there. For a one-off, use the `html` widget (sandboxed HTML/CSS/JS stored in the layout).
- **Sources**: `[sources.<name>]` in `config.toml`, served at `/api/data/<name>`. `type` picks the provider in `desk_display/providers/` (`json`, `ics`, `git_branches`); `kind` tells widgets what shape the data is. Providers can expose actions (`POST /api/data/<name>/actions/<action>`), e.g. `fetch` on a git source.
- **Local config**: `config.local.toml` (git-ignored) is merged over `config.toml`. Secrets (calendar address), location and repo paths go there, never in `config.toml`.
- Deleting a dashboard on screen moves its file to `dashboards/.trash/`.
- **Editing on screen**: press and hold for two seconds to enter edit mode. Any corner resizes (neighbours reflow), the body moves; portrait keeps its own heights and order.
- **Voice (tap-to-talk)**: the talk button in `client/client.js` posts a recording to `/api/voice/turn`; `desk_display/voice.py` runs ffmpeg -> an OpenAI-compatible transcription endpoint (vLLM serving Whisper on port 8011) -> `claude -p` in this project folder (file tools and web search from `[voice.brain]`, no shell, no MCP servers, secrets denied) -> speech (`desk_display/speech.py`, Kokoro or Piper), a sentence at a time. That headless run is "Clank": he reads this file, and a spoken request can change anything in the project. Settings are under `[voice]` in `config.toml`. Whisper is served by the one vLLM install on this machine, `~/Desktop/vllm` (with the `vllm[audio]` extra added), which must be started with `VLLM_USE_FLASHINFER_SAMPLER=0` (its CUDA 12.5 toolkit is too old to build that component).

## Tool surface for Claude (MCP server or equivalent)

- `show(html)` — transient answer card
- `list_dashboards()`, `read_dashboard(name)`, `write_dashboard(name, html)`
- `switch_dashboard(name)`
- `undo()` — revert last dashboard change

## Safety constraints

- Always-on mic: restrict Claude with `--allowedTools` to the tools above plus whatever is deliberately added. Never use `--dangerously-skip-permissions`.
- Bind the server to localhost/Tailscale only; no open ports on the LAN without auth.
- README must state that each user needs their own Claude login. Sharing one subscription through the app is not allowed.

## Hardware (not yet purchased)

Tablet shortlist, in order:

1. Refurbished Pixel Tablet with charging speaker dock, if found near $250. Officially unlockable bootloader; dock doubles as stand and speaker.
2. Refurbished Samsung Galaxy Tab A11+, about $190. 80% charge cap, long update support.
3. Amazon Fire HD 10, about $70 on sale. Unverified: mic streaming from the web view, charge limiting.

Until one arrives, the phone browser is the test client.

## Build order

1. **Display server + client page**: serve `dashboards/`, WebSocket push, swipe between dashboards, auto-scale to any screen density. One starter "Home" dashboard (clock, date, weather placeholder).
2. **Tap-to-talk**: client records audio, streams to server, server runs STT -> `claude -p` -> TTS, streams audio and an answer card back.
3. **Dashboard tools**: expose the tool surface above so voice can edit dashboards; git-commit every change.
4. **Fast path + polish**: local intent matching, listening/thinking/speaking states, streaming sentence-level TTS.
5. **Wake word**: openWakeWord, first server-side from a streamed mic, later on-device in the native shell.
6. **Android shell**: WebView app with immersive full screen, native mic/wake word, dedicated-device (lock task) mode, boot-to-app.
7. **Installers + README** for macOS, Linux, Windows.

## Open questions for the user

- License?
- Location for the weather source (`latitude` / `longitude` under `[variables]` in `config.toml`).
- Google Calendar: needs `calendar_url` (the calendar's "Secret address in iCal format") in `config.local.toml`.
- Personal sources still not connected: smart home, work items.
