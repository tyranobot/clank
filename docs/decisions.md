# Decisions, what was tried, and what is left

Why things are the way they are. Read this before undoing a choice or re-trying something that has already failed.

## Decisions

| Area | Choice | Why |
|---|---|---|
| Brain | `claude -p` with `--resume` and stream-json output | Uses the person's own Claude Code login; no API key |
| Server | Python and Starlette, one codebase | Runs on any operating system |
| Display | A web page: widgets on a grid, plus free-form pages | Editable by touch and by Claude, on any device |
| Pressing things in other apps | An accessibility service in the tablet app, for a fixed list of video streaming apps only | The user asked for it (21 November 2026) after "put the game on" stopped at Hulu's front page: Hulu has no link to a live programme, so only a press gets there. It is limited to streaming apps and refuses buying, renting and subscribing in code, because Clank answers to anyone in the room and reads strangers' text |
| Everyday apps on the tablet | Clank may also look and press in Maps, the clock, the calculator, Samsung News, YouTube Music, Spotify, Google TV, Photos and the gallery | The user chose this list on 23 November 2026, after Clank could not read traffic out of Google Maps. Left out on purpose: anything that sends a message, spends money, or changes the tablet or the house (mail, messages, phone, browsers, shops, settings, Tailscale, SmartThings). In these apps he also may not press sharing, posting, sending, calling, ordering or the trash |
| What a person records stays out of the layout | Each layout may have a companion, `<name>.local.json`, that git ignores. The server lays it over the layout for displays and, when a display saves, puts each setting where it belongs: hidden settings and ones marked `personal` in the companion, the rest in the layout | The repository is meant to be public, and the first commit of the Champions dashboard had the user's teams and battles in it (24 Nov 2026). Ignoring that one file would have put the layout itself outside git and solved it for one dashboard only. Tools and Clank write what is personal straight to the companion; a save that does not know a setting is personal leaves it wherever it already is |
| Pokemon Champions | Clank helps with team building from published ranked data (the Champions dashboard and the `champions_*` sources). On the tablet he may take pictures of the game's screen and press its menus, only to find and read the person's team; he does not play, spend or change anything | Asked for on 23 Nov 2026. He does not play: he is too slow for a turn clock and a bot in ranked play risks the account. Typing a team in after every change was too much work, and so was showing it to him screen by screen, so the user agreed first to pictures and then to presses, having been told that a game has no labels for code to judge a press by. What code does keep: touches land only while the game is in front (so never on the Play Store's payment sheet), and at most 60 a request (`WATCHED` in `Hands.java`; `MAX_GAME_TOUCHES` in `tablet_tools.py`) |
| Help during a Pokemon Champions battle | At the team preview the person asks Clank to scout: he takes one picture of the game, names the opponent's six, and the Battle tab shows what each usually runs beside the person's team. Wins and losses are recorded by the person with two buttons | Asked for on 23 Nov 2026. It is the same public usage data players look up by hand, so the person still plays every turn. Clank is too slow to advise turn by turn, and is told never to press, open an app or bring the display back while a battle is on. He looks only when asked: nothing watches the game by itself |
| Which four to bring in Pokemon Champions | Worked out on the display from a damage calculation: each of the person's Pokemon (their real sets) against each of the opponent's (the set most players run), by hardest hit each way and who moves first. Their own record then moves the order | A count of type matchups, the first attempt, ignored the moves and stats that were already known. Move data is cut down from Pokemon Showdown's (`client/vendor/champions-moves.json`), which is the main games' and may differ where Champions changed a move. All fifteen fours are scored (an answer to each of theirs, a charge for one of theirs most of the four are behind, pace and Fake Out, one Mega evolving, the person's record pulled towards nothing while battles are few), weighed between ordinary speed and Trick Room by how likely their six are to set it, and the two leads chosen from the best four. Not yet: weather wars, partners, and whether Champions really allows one Mega a battle, which was assumed |
| Battle help over the game | A Clank button floats over Pokemon Champions and opens the Battle tab in a panel beside it, so nothing means leaving the game | The user plays on the tablet the display runs on, and asked for as few switches between the two as possible (23 Nov 2026). Switching away at the matchup screen costs time on its clock and may be what once made the game report a battle as not completed. The user agreed to the app drawing over the game, and only over it |
| Dashboards beside a stream | The same button shows over the video streaming apps and opens a narrower panel: the sports dashboard first, with every other dashboard in a list, the last one chosen remembered | Asked for on 23 Nov 2026, to see scores, fantasy and odds without leaving a live game. It needs only the panel: no picture is taken in a streaming app (most would come back black anyway) and nothing more is pressed there than before |
| Tablet app | A thin Android WebView around the same page | A browser page cannot open other apps or hold the microphone without a touch. Everything else stays in the page, so a browser still works |
| Speech-to-text | Whisper large-v3-turbo on vLLM, behind an OpenAI-compatible address | Runs locally; any compatible server can be swapped in by config |
| Text-to-speech | Pocket TTS; Kokoro and Piper as options | The most lifelike of the local engines that are fast enough, and it runs on any OS |
| Wake phrase | A model trained here for "Hey Clank", openWakeWord style, run on the server | See below. On the server so that tuning needs no update on the tablet; the cost is that a display streams its microphone to this computer |
| Alarms | Clank's own, kept by the server | A web page cannot set one in another app, and they work on any device this way |
| Music | Spotify's Web API from the server, signed in once with PKCE; the tablet's Spotify app is just one of the devices | Spotify's servers can already move playback between every device on the account, which a page inside a WebView cannot. No client secret exists to keep. Anyone in the room can control the music, as with everything else Clank does |
| Email | Read-only, previews only, through an Apps Script bridge | Email is written by strangers and Clank holds tools; the less of it he can see or do, the less it can make him do |
| What counts as important email | Gmail's own markers | The user's choice over having Claude judge each message |
| Live data | The server refreshes what displays are watching and tells them when it changes; boards keep a copy | Widgets polling on their own timers each waited for the outside service, and showed new data up to a full interval late |
| Look and motion | A small kit of four libraries kept in the project (NumberFlow, uPlot, Lucide, Inter), no component framework | Widgets are plain files Clank writes while the display runs, so nothing may need a build step; nine dashboards load at once, so weight is paid nine times; and the display must work with no other site reachable. A full component kit (Web Awesome) would only have improved the settings forms |
| History | None kept yet; rules written first (`docs/storage.md`) | A display that runs for years must not fill a small computer's disk |
| Secrets | `config.local.toml`, filled into URLs by the server | Clank never sees them and cannot read the file |
| Colours | Catppuccin, four flavours | The user's choice |
| Maps | MapLibre with OpenFreeMap's tiles, in the kit | Timed on the tablet against Cesium (which the user knew and liked): MapLibre held 90 frames a second while moving, Cesium about 30 in 3D or flat. OpenFreeMap needs no key; ArcGIS or another tile service could replace it in `mapStyle()` |
| Git | The user commits by hand | The user's choice |
| Repository | `clank`, private, on the user's personal GitHub | The user's choice |
| Buttons that change outside services | Actions a source declares in the config, run only by a tap on a display. Clank may declare ones that reach the public internet; ones that reach this computer or the home network must be in `config.local.toml` | Clank can already send a stored key to any public address through a source's URL, so a public POST adds little; a POST into the home network (a lock, a router) is a new power, and stays a person's decision |
| Alerts | Shown only: a mark, a banner, or the display switching when idle. Never spoken, and Clank never starts a conversation himself | The user's choice (23 November 2026): he speaks only when spoken to |
| Auto-start | Thin per-OS installers (launchd, systemd, Task Scheduler), not yet written | The only OS-specific code the repository should hold |

## What was tried and did not work

- **A keyword spotter that needs no training** (sherpa-onnx, 3.3M parameters) as the wake word. It caught 146 of 147 clean synthetic clips and none of the user's six real attempts over a television. General speech recognisers (Whisper tiny and base, Moonshine) used as detectors did no better in noise. Synthetic tests of a wake word are optimistic; judge by recordings from the real room.
- **Training the wake model with too little "everything else".** With about 185,000 negative examples it false-woke some 150 times an hour. Adding 500 hours of everyday audio features brought that to about 1.5.
- **Ending a request on silence alone.** With a television on there is no silence, so requests ran to the time limit. They now also end when only sound much fainter than the speaker's voice is left.
- **Chatterbox Turbo** as the voice. More expressive, but only as fast as real time on this Mac, so every sentence was preceded by its own length in silence.
- **Half precision for Whisper on the Mac's CPU.** About ten times slower than full precision.
- **vLLM's Metal plugin** for Whisper. It does not support speech-to-text models.
- **Headless Chrome's fake microphone** for testing hands-free. It delivers silence on this Mac. `tools/dev/talk.py --wake` sends sound straight to the server instead.
- **Keeping the project on the Desktop.** iCloud removed local copies of its files when the disk filled (`docs/operations.md`).
- **Setting an alarm in Android's Clock app from the page.** A web page cannot.

## Measured, so nobody has to guess

- Wake phrase on the user's own recordings: four of five real attempts heard, no false wakes in 16 minutes of television, at `threshold = 0.5` with two looks in a row. Lowered to 0.3 on 2026-11-21 because the phrase was being missed on the tablet day to day; this has not been measured against television. The log now has a `nearly woke` line with the model's score whenever it was somewhat sure and did not wake, which is what to read before moving the threshold again.
- Wake phrase on held-out synthetic voices over background sound: 93% at 20 dB above the background, 81% at 10 dB, 65% at 5 dB.
- Listening costs about 14% of one processor core per display.
- Whisper: about 2.3 seconds per request. Pocket TTS: 0.25 seconds for a short sentence, 0.5 for a long one. Kokoro: 0.4 and 1.2.
- Clank building a new dashboard with a new source and widget, by voice: 75 to 85 seconds.
- Source data: about 1 millisecond from the server's copy, against 0.3 to 1.4 seconds when a request had to wait for the outside service. A tapped widget redraws in 5 to 9 milliseconds from the board's copy.
- The request log grew by about 2,500 lines in five minutes with one tablet watching; with routine requests left out, about 70.

## What is left

1. **Auto-start** for the display server and Whisper after a reboot.
2. **Listening while another app is in front.** Today the wake phrase only works while the display is on screen. The Android app would need a foreground service that keeps the microphone, and a way to come back ("Hey Clank, come back").
3. **Opening a stream at the game itself.** `open_link` opens whatever a link leads to; which of the tablet's streaming apps accept a link straight to a live event is untested.
4. **A better wake model.** Retrain with recordings of the people who actually use it; twenty repetitions each would help more than anything synthetic.
5. **Interrupting Clank by voice.** The microphone is ignored while he works or talks; only a tap stops him.
6. **Finish converting widgets to the kit.** Converted: stock, scores, currency, weather, air quality, sun, nearest plane, mail, alarms and days-since. Left as they were: the clock, countdown and timer (they show clock-style text, which the rolling number does not format) and the plain lists (headlines, calendar, branches, odds, to-do, note). Widget types that no dashboard used were removed in November 2026: the plane radar (the map replaced it), the moon, both crypto widgets, the song charts, the space widgets and the single-list world widgets; the ticker still shows their sources.
7. **A fast path** for simple commands, matched locally with no Claude call.
8. **Voice cloning** for Pocket TTS, which needs a Hugging Face login for gated weights.
10. **A brain that is not Claude Code** (an idea kept for later, November 2026). Make the brain a pluggable part: keep `claude -p` as one, and add an "endpoint" brain, our own agent loop against any OpenAI-style address, with our own file tools and the same fence (no shell, nothing outside the folder, no `config.local.toml` or `.cache/`), using the same MCP tool servers. Then choose per request: quick commands to a small local model, building to whichever model is trusted with it. The plumbing is about a week; the cost is capability, since building a dashboard takes a long playbook, hundreds of lines of code and twenty-odd tool calls, and reading his own drawings needs a model that sees. First step: far enough to run a question, a small edit and a full build against one open model, and compare.
9. **A README, a licence and installers** for macOS, Linux and Windows. The README must say that each person needs their own Claude login; sharing one subscription through the app is not allowed.

## Open questions for the user

- Which licence?
- Personal sources not yet connected: smart home, work items.
- Whether Kokoro, the fallback voice, is still wanted (310 MB of models).
