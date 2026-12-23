# Clank

Clank is a tablet on a desk. It shows dashboards you swipe between, listens for "Hey Clank", answers aloud, and changes what is on screen when you ask: "make me a dashboard for the game tonight", "put the weather next to my calendar".

A computer in your home runs it. The tablet is only a screen, a microphone and a speaker. Clank thinks with [Claude Code](https://claude.com/claude-code), running on that computer with a short, fixed list of tools and no shell. He can think with another model instead, from any provider or one you run at home: see "Another brain" in `docs/operations.md`.

## What you need

| | |
|---|---|
| A computer that stays on | macOS or Linux. This was built on a Mac mini with 16 GB of memory |
| [uv](https://docs.astral.sh/uv/) | Installs and runs Clank's Python. `brew install uv`, or the installer on its site |
| ffmpeg | `brew install ffmpeg`, or `sudo apt install ffmpeg` |
| Claude Code, signed in | Install it, run `claude` once and sign in. Not needed if he is to think with [another model](docs/operations.md#another-brain) |
| A speech-to-text server | Whisper, on this computer or another. See [Speech-to-text](#speech-to-text) |
| Chrome or Chromium | Optional. Lets Clank look at the dashboards he builds |
| [Tailscale](https://tailscale.com) | Only for a tablet or phone. See [Putting it on a tablet](#putting-it-on-a-tablet) |

## Setting it up

```
git clone <this repository> ~/clank
cd ~/clank
./clank setup
./clank start
```

`./clank setup` installs what the server is made of, makes your own settings file (`config.local.toml`), fetches three small models that hear the wake phrase, and checks every part. Anything missing is marked `FIX` with the next thing to do. Fix it and run setup again; it is safe to run as often as you like.

`./clank start` starts everything and waits until Clank has tested his voice, his hearing and his thinking. Then open the address it prints, in a browser on the same computer. Tap the button with Clank's face and talk, or use the keyboard button to type. The microphone button beside it turns his hearing off on that display, so that nothing is heard until you tap his face, and on again.

On macOS, keep the folder out of Desktop and Documents if they sync to iCloud: files that exist only in the cloud read as empty, and Clank breaks in confusing ways.

## Every day

One command does everything, from anywhere:

```
./clank start          start whatever is not running, from any state
./clank stop
./clank restart        stop and start Clank's server
./clank status         what is running, and whether he is ready
./clank doctor         check every part, and say how to mend what fails
./clank logs           watch what the server is saying
./clank autostart on   start Clank whenever you log in to this computer
```

**After a crash, a power cut or a reboot:** `./clank start`. It starts what is down, leaves alone what is up, and clears away a server that is stuck. From everything stopped to "Clank is ready" takes under a minute.

**So that you never have to:** `./clank autostart on` (macOS so far). Clank then starts whenever you log in. If nobody sits at the computer, turn on automatic login in System Settings as well, so a power cut ends with Clank running again. `./clank autostart off` undoes it.

**When something is wrong:** `./clank doctor`. It tests each part the way Clank uses it and tells you what to do about whichever fails.

**After changing code or settings:** the displays show a "Restart to apply changes" button. Press it, or run `./clank restart`. Either one refuses to restart into a version that would not start. Dashboards and widgets need no restart: they change on screen as the files do.

## Speech-to-text

Clank needs a server that speaks the OpenAI transcription API (`/v1/audio/transcriptions`). Out of the box he looks for one on this computer at port 8011.

The one used here is Whisper large-v3-turbo on [vLLM](https://docs.vllm.ai), installed in its own virtual environment at `~/vllm` with the audio extra. If `~/vllm/bin/vllm` exists, `./clank start` starts it for you, with:

```
vllm serve openai/whisper-large-v3-turbo --host 127.0.0.1 --port 8011 --dtype float32
```

The model downloads itself on the first start. On a Mac, vLLM has to be built from source for the processor, and `--dtype float32` matters: without it a request takes twenty seconds, not two. `docs/operations.md` has the details. Set `VLLM_HOME` if you install it somewhere else.

To use a server you already have, on any computer, put its address under `[voice.stt]` in `config.local.toml`; the example file shows how. `./clank start` then leaves starting it to you.

## Putting it on a tablet

The server only listens on the computer itself. Other devices reach it through Tailscale, which also gives the display the HTTPS that browsers demand before they allow a microphone.

1. Install Tailscale on the computer and on the tablet, signed in to the same account.
2. On the computer, once: `tailscale serve --bg 8765`. It remembers this across restarts.
3. Find the tablet's Tailscale address (in the Tailscale app) and list it under `[server]` in `config.local.toml`, beside this computer's own: `allowed_clients = ["127.0.0.1", "<the tablet's address>"]`. Once anything is listed, only listed devices may connect; there are no passwords. Do this before step 2 if others share your Tailscale account.
4. `./clank restart`, then open the `https://` address that `./clank start` printed, on the tablet.

In a browser everything works except opening the tablet's other apps. For that, and for a microphone that listens without a first touch, there is an Android app: `android/README.md`.

An iPhone or iPad uses the page: open it in Safari, then Share, **Add to Home Screen**. There Clank can open apps for you, though not look or press inside them, which iOS allows nobody. `docs/operations.md` has the steps and the differences, and a four-step shortcut that lets you ask Clank from Siri, the Action Button or CarPlay without opening the page.

## Making it yours

Everything personal goes in `config.local.toml`, which git never sees. `config.local.example.toml` lists what can go there, each with a line on where to get it:

- your location, for the weather
- your calendar, your important email, your Google Drive and your to-do and shopping lists, through small scripts you deploy to your own Google account (`tools/*.gs`)
- Spotify, a thermostat, sports odds
- what your Garmin watch records (sleep, steps, heart rate, activities), with a key you make on Garmin Connect
- parcels on their way to you and to people you are sending to, worked out from your order and shipping emails, and from the shop's own page for an order where there is one
- shortwave radio: a receiver you tune, with a dial, bands and a waterfall, heard through receivers their owners share on the internet
- a PIN that locks a group of dashboards, and a passphrase that lets Clank into them

Then just ask Clank. He builds dashboards, widgets and data sources himself and shows you the result. `docs/clank-playbook.md` is the method he follows.

## How it is kept safe

Clank answers to anyone in the room, and reads email and web pages written by strangers. So:

- He has no shell, and only the tools listed under `[voice.brain]` in `config.toml`.
- He cannot read `config.local.toml`, where the secrets are.
- He cannot restart the server, so a change to his own code or tools waits for a person.
- Only devices you list may connect, and the server is never on the open internet.
- He speaks only in a conversation somebody started.

`CLAUDE.md` has the full rules, for him and for anyone working on the code.

## Where to read more

| | |
|---|---|
| `CLAUDE.md` | The rules and a map of the code. Clank reads it on every request |
| `docs/operations.md` | Running and repairing it: models, devices, Spotify, the thermostat, a Garmin watch, parcels, what has gone wrong before |
| `docs/architecture.md` | How each part works, and every route |
| `docs/clank-playbook.md` | How dashboards, widgets and sources are built |
| `docs/storage.md` | What is written to disk, and what bounds each thing |
| `docs/decisions.md` | Why things are the way they are |
| `android/README.md` | The Android app |
