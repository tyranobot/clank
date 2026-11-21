# Decisions, what was tried, and what is left

Why things are the way they are. Read this before undoing a choice or re-trying something that has already failed.

## Decisions

| Area | Choice | Why |
|---|---|---|
| Brain | `claude -p` with `--resume` and stream-json output | Uses the person's own Claude Code login; no API key |
| Server | Python and Starlette, one codebase | Runs on any operating system |
| Display | A web page: widgets on a grid, plus free-form pages | Editable by touch and by Claude, on any device |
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
| Git | The user commits by hand | The user's choice |
| Repository | `clank`, private, on the user's personal GitHub | The user's choice |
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
6. **Finish converting widgets to the kit.** Converted: stock, scores, both crypto widgets, currency, weather, air quality, sun, space station, people in space, nearest plane, mail, alarms, earthquakes and days-since. Left as they were: the clock, countdown and timer (they show clock-style text, which the rolling number does not format), the plane radar and moon (drawings of their own), and the plain lists (news, headlines, calendar, branches, odds, music, to-do, note).
7. **A fast path** for simple commands, matched locally with no Claude call.
8. **Voice cloning** for Pocket TTS, which needs a Hugging Face login for gated weights.
9. **A README, a licence and installers** for macOS, Linux and Windows. The README must say that each person needs their own Claude login; sharing one subscription through the app is not allowed.

## Open questions for the user

- Which licence?
- Personal sources not yet connected: smart home, work items.
- Whether Kokoro, the fallback voice, is still wanted (310 MB of models).
