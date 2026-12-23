# Running Clank on this computer

What has to be running, how to check it, and what has gone wrong before. The first half applies anywhere; "This installation" at the end is this one Mac.

## What has to be running

| What | How it is started | Port |
|---|---|---|
| The display server | `uv run python -m desk_display` in the project folder | 8765 |
| Speech-to-text: Whisper on vLLM | `vllm serve openai/whisper-large-v3-turbo ...` | 8011 |
| Tailscale, serving the display over HTTPS | `tailscale serve --bg 8765` (it remembers) | 443 on the tailnet |

Text-to-speech and the wake phrase run inside the display server.

**`./clank` is the one command for a person** (`README.md` lists what it does):

```
./clank setup          # first time: install, settings file, hearing models, and a check of every part
./clank start          # start what is down, from any state, and wait until Clank is ready
./clank restart        # stop and start the server, refused if the new version would not start
./clank doctor         # test each part as Clank uses it, and say how to mend what fails
./clank autostart on   # macOS: start at login (a launchd agent that runs `./clank start` once)
```

`start` clears away a server that is there but answers nothing, which is what a crash can leave. It starts Whisper only when it is the local vLLM one (`~/vllm`, or `VLLM_HOME`); a speech-to-text server anywhere else is the person's to run. `setup` and `doctor` are `tools/clank_setup.py`: `setup` fetches the three hearing models (about 3 MB, sizes checked) and makes `config.local.toml` from the example. Starting at login is not the same as restarting after a crash: nothing brings the server back by itself while the computer stays up, because that would apply changed code with no person involved (see "Restarting, and who may").

Underneath it, for development sessions, `tools/dev/services.sh` does the first two properly:

```
tools/dev/services.sh status            # what is up, whether a restart is waiting, what is failing
tools/dev/services.sh start             # start whatever is not running
tools/dev/services.sh restart server    # after changing Python or the config
tools/dev/services.sh stop
```

It starts each one detached with a clean environment and appends to `.cache/logs/server.log` and `whisper.log`. Routine requests are not logged, and a log that passes 10 MB is cut to its newest part by the daily housekeeping (`docs/storage.md`). Two things it takes care of that are easy to get wrong by hand:

- **No `CLAUDE*` variables.** A server started from inside a Claude Code session would pass that session's variables to Clank's own runs. (`voice.py` strips them as well.)
- **The right `PATH`.** Clank's runs call whichever `claude` is first on the server's `PATH`, so it must include where Claude Code is installed (`~/.local/bin` for the native installer).


## Restarting, and who may

- **A development session may restart the server** with `tools/dev/services.sh restart server`. Check first that Clank is not in the middle of a request.
- **Clank may not**, and the server never restarts itself. When Python or the non-source config has changed, every display shows "Restart to apply changes"; pressing it tries the new version in a separate process (`python -m desk_display --check`) and refuses one that would not start.
- Before restarting by hand, run that check yourself: `uv run python -m desk_display --check`.

## Conversations and Clank's prompt

Clank's conversation continues until 30 minutes of quiet. A conversation in progress keeps the system prompt it began with, so **a change to his prompt is not seen until the next conversation**. To test a prompt change at once:

```
tools/dev/services.sh stop server
rm .cache/voice-session.json
tools/dev/services.sh start server
```

Claude Code keeps each conversation's record under `~/.claude/projects/`, keyed by the project folder's path. `tools/dev/talk.py` reads it to list the tools Clank used. With a model at an endpoint the record is `.cache/brain/<conversation>.json` instead.

## Another brain

Clank thinks with Claude Code unless told otherwise. He can think with any model that is served at an address, and does everything he does now: the same tools, rules, notes, handing over between a quick model and a full one, and hands-free conversation. How well he does it is the model's own affair. A question or a single action is within reach of most; building a widget takes a model that follows a long playbook, writes hundreds of lines and sees.

A person sets it up, in `config.local.toml`, which Clank can neither read nor write:

```
[endpoints.mine]
url = "https://api.example.com/v1"
model = "the-name-it-has-there"
api_key = "..."
```

Restart, and pick it on any display: the groups button, then **Model**, then its card. Claude Code is always one of the cards, and each endpoint with a `model` is another. The one tapped is asked for a word first; if it does not answer, nothing changes. Otherwise it takes the next request, on every display, with no restart and with the conversation carried over. Not while Clank is working. Then run `./clank doctor`, which has the model in use answer, use a tool and look at a picture, and says what to change if one of them fails.

What was picked is kept in `.cache/thinks-with.json` and goes before the config. With nothing picked, or if what was picked is no longer listed, `[voice.brain]` decides: `endpoint = "mine"` there makes an endpoint the one he starts with, and `model` there goes before the endpoint's own.

| Setting under `[endpoints.<name>]` | What it is |
|---|---|
| `url` | The address up to the version, as in the table below. The rest of the path is added |
| `protocol` | `openai` (chat completions, the default), `responses`, or `anthropic` |
| `model` | The model to use there. An endpoint without one is not offered on the displays |
| `api_key`, `headers` | The key, sent the way the protocol sends one. `headers` adds others, or replaces that one: `{ api-key = "..." }` for Azure |
| `extra` | Put into every request as it is: `{ temperature = 0.3 }`, `{ reasoning_effort = "low" }` |
| `context_tokens` | How much the model holds. If left out he asks the server, uses at most 400000 of what it says, and takes 128000 where it does not say. His instructions and tools alone take about 25,000, so under 50,000 is cramped. Past four fifths of it the oldest of a conversation is cut down |
| `max_output_tokens` | The most it may write in one message. Left to the server, or 32000 where the protocol demands a number |
| `sees` | `false` if the model cannot be shown pictures. Then name one that can, `endpoint` and `model`, under `[voice.brain.eyes]`: it tells him in words what is in each picture |
| `tool_calls` | Seldom needed. `"native"` (the default) hands the tools over the protocol's own way; `"text"` describes them to the model in words and reads its calls out of what it writes, for a model or a server with no tool calling. Clank changes over by himself, until the next restart, when the server says it has no tool calling, or when it swallows calls written as text. Set `"text"` only for a server that takes the tools and says nothing while its model never uses them (`./clank doctor` shows that) |
| `thinks_first` | `true` if he says his reasoning aloud: for a server that sends it as text and marks only its end |
| `check_certificate` | `false` for a server at home with a certificate of its own making |
| `timeout_seconds` | How long it may be silent; 600 |

| Served by | `url` |
|---|---|
| OpenAI | `https://api.openai.com/v1`, with `protocol = "responses"` |
| Anthropic | `https://api.anthropic.com/v1`, with `protocol = "anthropic"` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| OpenRouter, Groq, Mistral, DeepSeek | their OpenAI-compatible address |
| vLLM, llama.cpp, LM Studio | `http://<host>:<port>/v1`. vLLM must be started with `--enable-auto-tool-choice` and the model's `--tool-call-parser` |
| Ollama | `http://<host>:11434/v1`. Its context is small unless `OLLAMA_CONTEXT_LENGTH` is raised |

**A quick model as well.** The quick one in `config.toml` is one of Claude Code's, so once the brain is at an endpoint it is left out, unless `[voice.brain.quick]` names an `endpoint` too. The two may be on different servers, or one of them Claude Code (`endpoint = "claude-code"`): the one that takes over is told what was said so far.

**Web search** is part of Claude Code; for any other model it goes to the MCP server named under `[voice.brain.search]`.

What each request says goes to whoever runs the endpoint: what was asked, his notes, and whatever his tools read for it (calendar, email subjects, files). Choose one you would show those to.

## Checking that it works

```
tools/dev/services.sh status
uv run python tools/dev/talk.py "what's the weather?"                 # a tapped request, end to end
uv run python tools/dev/talk.py --wake "Hey Clank, what time is it?"   # through the wake phrase
uv run python tools/dev/look.py home --tablet                          # prints the path of a picture
```

`talk.py` really does talk to Clank: he will do what is asked. Ask for things that change nothing, or clean up afterwards.

Normal timings here: words heard about 3 seconds after the request ends, first speech 2 to 6 seconds later for a plain answer, a minute or more when he builds something.

## Models and where they live

| Model | Where | How it gets there |
|---|---|---|
| Whisper large-v3-turbo | `~/.cache/huggingface` | vLLM downloads it on first start |
| Pocket TTS and its voices | `~/.cache/huggingface` | Downloaded on first use. Voice cloning needs gated weights and a Hugging Face login, and is not set up |
| Kokoro (the fallback voice) | `.cache/kokoro/` | `kokoro-v1.0.onnx` and `voices-v1.0.bin` from the kokoro-onnx project's `model-files-v1.0` release |
| Wake phrase | `models/hey-clank.onnx` | In the repository |
| Wake phrase features | `.cache/wake/melspectrogram.onnx`, `embedding_model.onnx` | openWakeWord's GitHub releases (v0.5.1) |
| Speech detector | `.cache/wake/silero_vad.onnx` | sherpa-onnx's GitHub releases (`asr-models`) |

## Clank's voice

Under `[voice.tts]`: `voice` is one of the engine's built-in names (for Pocket TTS: alba, charles, paul, george, michael, peter_yearsley, stuart_bell, jean and others, all fetched with the model), `pitch` raises it in semitones and `robot` (0 to 1) adds a metallic ring. Restart to apply. After a change, `./clank start` must still end in "Clank is ready": his own voice saying so is what speech-to-text is tested on.

## Devices

- Displays reach the server through `tailscale serve`, which supplies the HTTPS that browsers need for the microphone. The server itself listens on localhost only.
- Behind `tailscale serve` the server sees each device's tailnet address. A new device must be added to `allowed_clients` in `config.local.toml`, then the server restarted; until then it is refused.
- On the tablet the display runs in the Android app (`android/README.md`). In a browser everything works except opening other apps.

### An iPhone

There is no iPhone app; the phone uses the display's page, kept on the Home Screen so it opens full screen like one.

1. Tailscale on the phone, signed in to the same account, and the phone's Tailscale address in `allowed_clients`.
2. In Safari, open the display's `https://` address, then Share, **Add to Home Screen**. Open Clank from the icon from then on.
3. Tap the talk button once and allow the microphone. To stop the phone asking again each time: Settings, Apps, Safari, Microphone, **Allow**.

What is the same as the tablet: every dashboard, typing and talking to Clank, his voice, alarms and alerts while the page is open, locked groups, and opening apps (below). What differs, because iOS does not let a page or any app do it:

- Clank cannot look or press inside another app on a phone, and no Clank button is drawn over one. He opens the app as near to the thing as a link gets and says what to tap.
- An app opens by itself only where its scheme is in the page's table (Netflix, YouTube, Spotify and Apple Maps so far); for the rest a button appears and one tap opens it. Which apps he can name is that table, `PHONE_APPS` in `client/client.js`; he cannot see which are installed.
- iOS may want one touch on the page after it is opened before it will listen for "Hey Clank" or play sound, and it stops both when the page is not in front. Alarms therefore ring on the phone only while Clank is open.
- What is asked for on the phone opens on the phone; what is asked for on the tablet opens on the tablet.

### Notifications on the phone

With Clank opened from its Home Screen icon (not in a Safari tab), a bell appears in the dock. Tap it and allow notifications. From then on every alert that would raise a banner on a display ("Leave by 8:10 for ...", an important email, a service in trouble) and every alarm or timer that rings also arrives on the phone as a notification, with Clank closed. Tapping one opens Clank at that dashboard. Tap the bell again to turn them off; iOS can also silence them in Settings, Notifications, Clank. It needs iOS 16.4 or later. What is sent is sealed for that phone, so Apple's notification service carries it without being able to read it.

### Asking Clank from Siri, the Action Button or CarPlay

A shortcut on the phone can take down what you say, send it to Clank and read his reply aloud, with the Clank page closed. It works wherever Tailscale on the phone is connected. Make it once, in the Shortcuts app:

1. **+**, and name it "Ask Clank".
2. Add **Dictate Text**.
3. Add **Get Contents of URL**. The URL is the display's `https://` address followed by `/api/ask`. Open the arrow: Method **POST**, Request Body **JSON**, and add one field, `text`, of type Text, whose value is the **Dictated Text** from step 2.
4. Add **Speak Text**, speaking the **Contents of URL**.

Then say "Hey Siri, Ask Clank", or give the shortcut to the Action Button (Settings, Action Button, Shortcut). An Apple Watch and CarPlay run it the same way.

Clank is told the request came this way: he answers in words alone and does not send you to a display you cannot see. Timers, music, the calendar and questions all work; nothing can be opened on the phone this way. A request that takes longer than 45 seconds is answered "I am still working on that" and carries on. The route is `POST /api/ask` (`ask_plainly` in `server.py`): JSON in, plain text out, from listed devices only.

## Connecting Spotify

Needs Spotify Premium on the account that does step 1. Done once; the sign-in then lasts six months.

1. At `developer.spotify.com/dashboard`, sign in and create an app. Any name and description. For the redirect URI enter exactly `http://127.0.0.1:8765/api/spotify/callback`, and tick "Web API".
2. Copy the app's client ID into `config.local.toml`, under `[variables]`: `spotify_client_id = "..."`. Press Restart on a display, or run `tools/dev/services.sh restart server`.
3. In a browser on this computer (not the tablet), open `http://127.0.0.1:8765/api/spotify/login` and agree. The page then says Spotify is connected.

A device shows up only while Spotify is open on it. To disconnect, delete `.cache/spotify-account.json`, and remove Clank under "Apps" in the Spotify account's settings. If the dashboard says to sign in again, repeat step 3.

## Connecting a thermostat

Clank reads a thermostat over HomeKit on the home network, with no cloud account. A device belongs to one HomeKit home at a time, so one that is in Apple's Home app must be removed from it first.

1. On the thermostat, open its HomeKit screen so that the eight-digit code shows (ecobee: Main Menu, Settings, HomeKit; Reset HomeKit first if it says it is paired).
2. At this computer: `uv run python tools/homekit_pair.py thermostat`, and type the code. The keys go to `.cache/homekit.json`.
3. In `config.local.toml`, add a source: `[sources.house]` with `type = "homekit"`, `kind = "climate"`, `device = "thermostat"`, `always = true`, `refresh_seconds = 30`. Restart the server.

It is read-only. Its history is kept in memory, so the charts and the running times start again when the server does.

## Connecting a Garmin watch

The Garmin dashboard reads what the watch has recorded through Garmin's Personal API, which gives a person their own data and nothing else, and only reads.

1. On Garmin Connect's website (not the phone app), open Settings, then Personal API Key (`connect.garmin.com/app/settings/personalApiToken`). Create a key, accept the terms and choose how long it lasts: 30, 90 or 180 days, or a year. It is shown once.
2. Put it under `[variables]` in `config.local.toml`: `garmin_api_key = "..."`. It works like a password.
3. Reload the sources (ask Clank, or `./clank restart`). The Garmin dashboard fills in within a minute.

Things to know. Garmin sends an email about a week before a key runs out; when it has, every Garmin tile says "Garmin did not accept the key", and the cure is a new key in the same place. The watch sends what it has recorded only when it syncs with the phone, so a tile can be as old as the last sync: the full-screen views say when that was. The day so far is asked for every ten minutes, activities every fifteen and the past year every hour, and only while a display is showing them; Garmin publishes no limit on how often it may be asked, and "Garmin says it has been asked too often" on a tile means one was met: raise `refresh_seconds` on the `garmin_*` sources in `config.toml`. An account kept on Garmin's servers in China needs `china = true` on each of those sources. What is fetched is held in memory and in the snapshots under `.cache/state/`, like every source, and nowhere else. "Garmin is not answering just now" is Garmin's own servers being busy; it is tried again within a minute. The key is exchanged for a token that lasts a day, kept in `.cache/garmin-token.json`: asking for many tokens in a few minutes makes Garmin's sign-in stop answering for a while, which is why it is kept.

## The look of the display

Tap the groups button in the left corner of the strip, then Theme, then a look. Every display changes within a second or two and keeps the look across restarts. The name is in `dashboards/.theme.json`; deleting that file puts every display back in Classic at its next load, and so does `curl -X PUT -H 'Content-Type: application/json' -d '{"theme": "classic"}' http://127.0.0.1:8765/api/theme`.

## The family calendar

The Calendar dashboard works the way a kitchen touch calendar does, and `docs/decisions.md` says where it differs from one. What a person needs to know to run it:

- **Profiles** are made the first time it is shown: one for each person the old chore chart named, or one called Family, and a label for each calendar that is only read (the holidays). Add, rename, recolor and remove them from Filter on any of its tabs. Whose each calendar is, is at the bottom of the calendar's own Filter; an event can be given to other people from its pencil.
- **Its settings** (days in the Schedule view, the week's first day, the 24-hour clock, color-coding, countdowns, dimming what is past, shading weekends) are the calendar widget's, on the Calendar tab: hold the dashboard to edit it, then the widget's settings button.
- **Events that repeat** need the calendar script that can make them. One deployed before 13 December 2026 cannot, and the form's Repeats switch says so (this installation's was brought up to date on 14 December 2026, and a repeating event made, one occurrence changed, one deleted and all deleted through it). The same script is what lets one occurrence be changed or deleted alone: This event or All events. To bring it up to date, open the project at script.google.com, replace what is in the editor with the whole of `tools/google-calendar-bridge.gs`, then Deploy > Manage deployments, the pencil, Version: "New version", Deploy. The address stays the same, and nothing here needs changing; the switch works once the calendar has next been read.
- **Lists said aloud** ("add milk to my shopping list") go to Google Tasks, which the Lists tab shows beside its own lists when `tasks_bridge_url` is set. Its own lists (the Grocery List the meal plan fills, sections, colors) are kept on the display and are not in Google.
- **Sleep mode and the photo screensaver** are set on the Sleep and Settings tabs, and belong to the display they are set on: the tablet and a phone each have their own. Asleep, the screen is dark until it is tapped. In the tablet's app from 0.16 the screen's own light is also turned down as far as Android allows; in a browser only the picture goes dark. Nothing can switch the screen fully off and still wake it with a tap. The screensaver shows whatever pictures are in `photos/` beside the config on this computer (or the folder `photos_dir` names under `[display]` in `config.local.toml`): put JPEG, PNG or WebP files there, and a display finds them within a quarter of an hour. The folder is not tracked.
- **Events from a picture**: Add, then Photo, takes or picks a picture of a schedule or an invitation and hands it to Clank, who says what he found and adds the events once told yes. In a browser, the iPhone's included, the picture comes from the browser's own chooser; in the tablet's app, from 0.16, from the tablet's camera in a box on the display (Android asks once whether Clank may use the camera). An older app leaves Photo out.
- **Moving things**: hold an item of a list, a routine, a person's column of tasks (by its name) or a planned meal for half a second, then drag it.

## Following parcels

The Deliveries dashboard works out what is on its way from order and shipping emails, through the mail bridge (`tools/google-mail-bridge.gs`, its second version or later: the one that can show a whole email). Nothing new is deployed for it.

1. Put your own town under `[variables]` in `config.local.toml`: `parcels_home = "Springfield, IL"` (a list of towns works too). Without it every parcel is shown together, since nothing says which are going to other people.
2. Reload the sources (ask Clank, or `./clank restart`).

Where an email links to the shop's own page for the order, that page is read every half hour for news later than the email: whether it has shipped, the day it is due, when it came. This works for shops run on Shopify, which is most small ones; it cannot be done for Amazon (its pages want you signed in) or for the carriers' own tracking pages (they answer only a browser a person is using). A parcel's page on the dashboard says when its order page was last read and what it said. It needs a browser on this computer, named by `browser` on `[sources.parcels]`: `google-chrome` unless `config.local.toml` gives the whole path, as on a Mac:

```
[sources.parcels]
browser = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

If no page is ever read, the log says why once ("an order page could not be read").

Things to know. Apart from those pages it knows only what emails say, and no carrier is asked. A shop that never writes when a parcel arrives would leave it "on its way" for ever, so a parcel is taken to have come by itself a day after it was out for delivery or due, or a week after it shipped with no day given, and is then shown as likely arrived. Where that is wrong, its page has "It has not come"; and any parcel's page has "Mark as arrived". After a restart it reads the mailbox again a part at a time, newest first, and says so until it has caught up, usually within half an hour of the dashboard being open. A sender that is not a shop can be left out with `skip = ["their-address.com"]` on `[sources.parcels]`. "Gmail has been asked a lot this minute" clears by itself.

## The radio

The Radio dashboard needs nothing set up: tap Listen. It plays shortwave through a receiver somebody shares on the internet, picked as the nearest one to the place in the config that hears well and has room.

Adding broadcasts. Weather radio, fire and police are not on shortwave, so the radio's dial cannot reach them; where somebody streams one on the internet, it can be named and played from the Broadcasts list. Add a `[sources.radio_stations]` table to `config.local.toml` (the commented block in `config.toml` shows its shape) with one line for each station: a name, a line about it, the stream's address and a web page for it. Volunteers stream many NOAA weather radio stations; `noaaweatherradio.org` lists them with their addresses. Check that a stream really carries what it says before relying on it: one listed for a station turned out to be silence. Broadcastify, which has most fire and police feeds, gives a feed's stream address only to premium subscribers (on the feed's page, under Feed Details); put such an address under `[variables]` and name it in the station's `stream` as a `{placeholder}`, and until then the station offers a button that opens its page. Reload the sources afterwards.

Things to know. What can be heard depends on the receiver, the band and the hour, as on any shortwave set: the lower bands carry at night and the higher ones by day. A receiver may be full, switched off, or limit how long one listener stays; the radio passes over one that does not answer, and "Choose a receiver" or the map picks another. About half of all receivers sit behind one shared proxy, and when that is down none of them answers. The radio stops by itself after an hour without a touch. While Clank is being spoken to or is speaking it drops to a whisper, but its sound still reaches the tablet's microphone the rest of the time, so with it playing the wake phrase may be missed more often, or heard when nobody said it.

## Connecting the television

Clank can turn a Samsung television on the home network on and off, change its volume, press a few keys of its remote (mute, play, pause, home, back, the inputs) and open one of its apps. He cannot see its screen, so he is given no arrows and no OK: choosing a show inside an app stays with the remote.

1. Turn the television on and have its remote in your hand.
2. At this computer: `uv run python tools/tv_pair.py`. The television asks whether to allow "Clank"; choose **Allow**. What it hands back goes to `.cache/tv.json`.
3. To let him turn it on from off: on the television, Settings, General, Network, Expert Settings, **Power On with Mobile**.

No restart is needed. `uv run python tools/tv_pair.py --forget` undoes it. If the television is given a new address by the router, Clank looks for it on the network and keeps the new one. The input keys (`hdmi1` to `hdmi4`) are sent as the remote's own codes and have not been tried on this model.

## What has gone wrong before

**Files reading as empty; git saying "not a git repository"; Clank's tools "not connecting".** The project was on the Desktop, which syncs to iCloud Drive. When the disk filled, macOS kept thousands of files only in the cloud. To a sandboxed process those files read as empty. The cure was to move the project and vLLM out of Desktop and Documents and to rebuild both Python environments. If it ever recurs: `find . -type f -flags +dataless | wc -l` counts the affected files, and reading them from an unsandboxed shell brings them back. Keep some disk free.

**Clank starts a job, never finishes it, and does not remember being asked** (17 December 2026). A dashboard was asked for three times by voice and each time the work was cut off part way: once by the phrase said over his work with nothing after it, twice by the tablet's listening connection closing (it reopened nine times in a few minutes, after the look had been changed a dozen times in a row, each change loading every dashboard again). A Restart pressed in between lost the conversation, because a request with no reply had never been written down. All three are mended (`docs/architecture.md`, "His work outlives the connection" and what follows). To see it happen again: `grep -E "listening connection|carries on|told to stop|over his work" .cache/logs/server.log | tail`, and Clank's own record of each conversation is under `~/.claude/projects/` in the folder named for this project.

**"Hey Clank" not heard.** See the `clank-wake` skill. The usual causes, in order: the display's microphone connection is not open (`services.sh status` counts recent connections; the talk button shows a steady ring when it is), the page asked for the microphone before it was allowed, or the room is too loud for the model.

**A request that never ends, or is cut short.** The end of a request is found by loudness relative to the speaker's own voice (`NEAR_FRACTION` in `wake.py`) and by the speech detector (`silence_seconds`). A television louder than the speaker defeats the first.

**The display feeling slow, or live data arriving late.** Requests for source data should take a few milliseconds: `curl -s -o /dev/null -w '%{time_total}\n' http://127.0.0.1:8765/api/data/<name>`, twice. If the second is slow, the server is waiting on the outside service instead of answering from its copy. If data is fresh on the server but late on screen, the notices are not arriving: the display's WebSocket to `/ws` is down, which the "Reconnecting…" notice on the display also shows.

**Speech-to-text taking 20 seconds.** vLLM was started without `--dtype float32`. Half precision on a Mac's CPU is about ten times slower.

**The wrong `claude`, or "model not found".** The server's `PATH` decides which Claude Code Clank's runs use. An old one does not know new model names.

**A widget blank on the tablet but fine in a preview, or the reverse.** Read `client_problems` in `server-status.json` for script errors with file and line, and `screen-state.json` for the error text a widget is showing.

**Sound refused on a display.** Browsers only play sound after a touch. The shell starts the speaker on silence at the first touch; the Android app needs no touch.

**Calendar, weather or odds widgets asking for a setting.** The value is missing from `[variables]` in `config.local.toml`.

**A forgotten PIN or passphrase for the locked groups.** Both are under `[locks]` in `config.local.toml`; read or change them there and restart the server. To unlock a group without a display, stop the server, delete that group from `.cache/locks.json` (or the whole file, which unlocks every group), and start it again: the dashboards are ordinary again and in no group, so look for them under "All". If Clank does not hear the passphrase, it is being written down differently from how it is spelled (a single short word often is): type it to him, or choose two or three ordinary words.

## This installation

- **Server**: an M4 Mac mini with 16 GB. The project is at `~/clank`; vLLM is a virtual environment at `~/vllm`, built for the CPU from source in `~/vllm/src` (v0.34.0, with the audio extra), because vLLM has no ready-made Mac build and its Metal plugin cannot run Whisper.
- **Neither folder may go in Desktop or Documents**, for the iCloud reason above.
- **Whisper** is started with `VLLM_CPU_KVCACHE_SPACE=2` (GB; the default reserves more memory than it needs) and `--dtype float32`. It takes about 2 to 3 seconds per request.
- **The screen picture** uses Chrome by its full path, set under `[screen]` in `config.local.toml`, because `google-chrome` is not on the `PATH` on macOS.
- **Tailscale** is the Tailscale app, signed in to the personal tailnet. The display's address is in `config.local.toml`'s comments and in `tailscale serve status`; it is not written in tracked files.
- **Display**: a Samsung Galaxy Tab A11+ running the Android app. An iPhone with the page on its Home Screen was the first test client.
- **Android build tools** are installed through Homebrew: `openjdk@17`, `gradle`, and the `android-commandlinetools` cask (the SDK is under `/opt/homebrew/share/android-commandlinetools`).
