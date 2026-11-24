"""Voice turns: a recording goes in; the words heard, the reply and its speech come out.

  recording -> ffmpeg (to 16 kHz WAV) -> speech-to-text server -> claude -p -> speech

The reply is streamed: each sentence is spoken as soon as Claude has written it.

Claude runs headless in the folder named in the config (the project itself, so
a spoken request can change dashboards, widgets and code). It gets only the
tools the config lists, the config's deny rules, and only the MCP servers the config names. Edits
outside that folder are refused because nothing is there to approve them.
"""

import asyncio
import base64
import io
import json
import os
import re
import sys
import tempfile
import time
import wave
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import httpx
import numpy

from desk_display.dashboards import is_valid_name
from desk_display.speech import create_speaker

CONVERT_TIMEOUT_SECONDS = 30
# A recording shorter or quieter than this holds no speech. Whisper invents
# words for silence ("Thank you."), so such recordings never reach it.
MIN_SPEECH_SECONDS = 0.4
MIN_SPEECH_LOUDNESS = 120  # root mean square of 16-bit samples
HAS_WORDS = re.compile(r"\w")
# While Claude works without saying anything, a line is sent this often so the
# connection is not dropped as idle and the screen can show that work continues.
WORKING_NOTICE_SECONDS = 5
TRANSCRIBE_TIMEOUT_SECONDS = 60
STREAM_LINE_LIMIT = 4 * 1024 * 1024
SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
# How much of a conversation is kept for a display to show again.
MAX_EXCHANGES = 40
MAX_EXCHANGE_CHARS = 4000

# What Clank is doing, in words fit to show while he works: each of his tools
# as a short phrase. {file} is the name of the file the tool was given.
ACTIVITIES = {
    "Read": "Reading {file}",
    "Edit": "Changing {file}",
    "Write": "Writing {file}",
    "Glob": "Looking through the project",
    "Grep": "Looking through the project",
    "WebSearch": "Searching the web",
    "WebFetch": "Reading a web page",
    "mcp__workshop__probe_url": "Trying a data source",
    "mcp__workshop__list_sources": "Checking the data sources",
    "mcp__workshop__read_source": "Reading the live data",
    "mcp__workshop__reload_sources": "Loading the new source",
    "mcp__workshop__check_dashboard": "Checking the layout",
    "mcp__workshop__preview": "Drawing a preview",
    "mcp__workshop__show_dashboard": "Bringing it on screen",
    "mcp__workshop__delete_dashboard": "Removing a dashboard",
    "mcp__workshop__list_save_points": "Finding an earlier version",
    "mcp__workshop__restore_save_point": "Putting it back as it was",
    "mcp__workshop__display_ready": "Checking it is on screen",
    "mcp__workshop__probe_page": "Reading a web page",
    "mcp__workshop__order_dashboards": "Putting the dashboards in order",
    "mcp__workshop__try_alert": "Trying an alert",
    "mcp__workshop__mcp_servers": "Checking which services I know",
    "mcp__workshop__mcp_list_tools": "Looking over a data service",
    "mcp__workshop__mcp_call_tool": "Asking a data service",
    "mcp__calendar__list_events": "Checking your calendar",
    "mcp__calendar__create_event": "Adding to your calendar",
    "mcp__calendar__update_event": "Changing your calendar",
    "mcp__calendar__delete_event": "Changing your calendar",
    "mcp__alarms__set_alarm": "Setting an alarm",
    "mcp__alarms__set_timer": "Starting a timer",
    "mcp__alarms__list_alarms": "Checking your alarms",
    "mcp__alarms__cancel_alarm": "Cancelling an alarm",
    "mcp__alarms__stop_alarm": "Silencing the alarm",
    "mcp__spotify__now_playing": "Checking what is playing",
    "mcp__spotify__devices": "Looking for speakers",
    "mcp__spotify__play": "Putting the music on",
    "mcp__spotify__pause": "Pausing the music",
    "mcp__spotify__skip": "Changing the song",
    "mcp__spotify__move_to": "Moving the music",
    "mcp__spotify__set_volume": "Setting the volume",
    "mcp__spotify__search": "Searching Spotify",
    "mcp__spotify__my_playlists": "Looking at your playlists",
    "mcp__spotify__recently_played": "Looking at what you played",
    "mcp__tablet__list_apps": "Looking at the tablet's apps",
    "mcp__tablet__open_app": "Opening an app",
    "mcp__tablet__open_link": "Opening a link",
    "mcp__tablet__link_apps": "Checking which app takes a link",
    "mcp__tablet__search_app": "Searching in an app",
    "mcp__tablet__look_in_app": "Looking at the app",
    "mcp__tablet__come_back": "Coming back to the display",
    "mcp__tablet__tap_in_app": "Pressing something in the app",
    "mcp__tablet__type_in_app": "Typing in the app",
    "mcp__tablet__scroll_in_app": "Scrolling the app",
    "mcp__tablet__back_in_app": "Going back in the app",
    "mcp__tablet__watch_game": "Watching the game",
    "mcp__tablet__open_game": "Opening the game",
    "mcp__tablet__battle_opponent": "Putting the opponent on the dashboard",
    "mcp__tablet__battle_plan": "Putting the plan on the dashboard",
    "mcp__tablet__look_at_game": "Looking at the game",
    "mcp__tablet__press_in_game": "Pressing in the game",
    "mcp__tablet__slide_in_game": "Scrolling in the game",
}
# Files whose names mean more said another way.
FILE_NAMES = {
    "screen.png": "the picture of the screen",
    "screen-state.json": "what the screen reports",
    "server-status.json": "the server's status",
    "preview.png": "the preview",
    "clank-playbook.md": "the playbook",
    "clank-notes.md": "my notes",
    "config.toml": "the settings",
    "CLAUDE.md": "the project notes",
}


def describe_activity(tool: str, given: dict) -> str:
    """What a tool call is, in a few plain words for the display."""
    phrase = ACTIVITIES.get(tool, "Working")
    name = Path(str(given.get("file_path", ""))).name
    file = FILE_NAMES.get(name, name) or "a file"
    if name.endswith(".json") and "dashboards" in str(given.get("file_path", "")):
        file = f"the {Path(name).stem} dashboard"
    elif name.endswith(".js") and "widgets" in str(given.get("file_path", "")):
        file = f"the {Path(name).stem} widget"
    return phrase.format(file=file)


MARKUP = re.compile(r"[*_#`]+")


@dataclass(frozen=True)
class VoiceSettings:
    enabled: bool
    # Any OpenAI-compatible /v1/audio/transcriptions endpoint.
    stt_url: str
    stt_model: str
    stt_language: str
    brain_model: str
    brain_tools: list[str]
    # Permission rules that are always refused, e.g. "Read(./config.local.toml)".
    brain_denied: list[str]
    brain_workdir: Path
    # Extra tools, by name. A string is a Python module in this project that
    # serves them over MCP, started by Claude Code for the length of a request.
    # A table with a `url` (and optional `headers`) is a remote MCP server.
    brain_mcp: dict[str, str | dict]
    # The config these settings came from, handed on to those modules.
    config_path: Path
    system_prompt: str
    # A pause this long starts a fresh conversation.
    idle_reset_seconds: float
    # Claude's long-term notes: shown to it at the start of every conversation,
    # and edited by it when it is told something worth keeping.
    notes_path: Path
    notes_max_chars: int
    tts_engine: str
    tts_model_dir: Path
    tts_voice: str
    # 1 is the voice's natural pace; higher is faster.
    tts_speed: float
    max_recording_bytes: int


class VoiceError(Exception):
    """A voice turn could not be completed; the message is fit to show the user."""


def split_sentences(text: str) -> tuple[list[str], str]:
    """Complete sentences in `text`, and the unfinished remainder."""
    parts = SENTENCE_END.split(text)
    return parts[:-1], parts[-1]


def clean_environment() -> dict[str, str]:
    """This process's environment without the variables of any Claude Code session
    it was started from, so the headless run stands alone."""
    return {name: value for name, value in os.environ.items() if not name.startswith("CLAUDE")}


async def to_wav(recording: bytes) -> bytes:
    """Whatever the browser recorded (WebM, MP4, ...) as 16 kHz mono WAV."""
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "recording"
        target = Path(folder) / "speech.wav"
        source.write_bytes(recording)
        process = await asyncio.create_subprocess_exec(
            "ffmpeg", "-loglevel", "error", "-y", "-i", str(source),
            "-ac", "1", "-ar", "16000", str(target),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )  # fmt: skip
        try:
            await asyncio.wait_for(process.wait(), CONVERT_TIMEOUT_SECONDS)
        except TimeoutError:
            process.kill()
            await process.wait()
        if process.returncode != 0 or not target.exists():
            raise VoiceError("I could not read that recording.")
        return target.read_bytes()


def holds_speech(wav: bytes) -> bool:
    """Whether a WAV recording is long and loud enough to contain someone talking."""
    with wave.open(io.BytesIO(wav), "rb") as wav_file:
        seconds = wav_file.getnframes() / wav_file.getframerate()
        samples = numpy.frombuffer(wav_file.readframes(wav_file.getnframes()), dtype=numpy.int16)
    if seconds < MIN_SPEECH_SECONDS or samples.size == 0:
        return False
    loudness = float(numpy.sqrt(numpy.mean(samples.astype(numpy.float64) ** 2)))
    return loudness >= MIN_SPEECH_LOUDNESS


class VoiceAssistant:
    def __init__(
        self, settings: VoiceSettings, client: httpx.AsyncClient, state_path: Path
    ) -> None:
        self.settings = settings
        self.client = client
        # Where the conversation in progress is remembered, so restarting the
        # server does not make Claude forget what it was in the middle of.
        self.state_path = state_path
        self.lock = asyncio.Lock()
        self.session_id: str | None = None
        self.last_turn_at = 0.0
        # The conversation in progress, for a display to show again after its
        # panel has been closed: [{heard, reply, at, typed}], oldest first.
        self.exchanges: list[dict] = []
        self.load_state()
        self.speaker = create_speaker(
            settings.tts_engine, settings.tts_model_dir, settings.tts_voice, settings.tts_speed
        )

    def load_state(self) -> None:
        try:
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            self.session_id = state["session_id"]
            self.last_turn_at = float(state["last_turn_at"])
            self.exchanges = list(state.get("exchanges", []))
        except (OSError, ValueError, KeyError, TypeError):
            return

    def save_state(self) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        state = {
            "session_id": self.session_id,
            "last_turn_at": self.last_turn_at,
            "exchanges": self.exchanges,
        }
        self.state_path.write_text(json.dumps(state), encoding="utf-8")

    def conversation(self) -> dict:
        """The conversation in progress, and when it will be forgotten: the
        same moment Claude stops being able to continue it. Empty once that
        has passed."""
        forgotten_at = self.last_turn_at + self.settings.idle_reset_seconds
        if time.time() > forgotten_at:
            return {"exchanges": [], "forgotten_at": None}
        return {"exchanges": self.exchanges, "forgotten_at": forgotten_at}

    def read_notes(self) -> str:
        try:
            notes = self.settings.notes_path.read_text(encoding="utf-8").strip()
        except OSError:
            return ""
        return notes[: self.settings.notes_max_chars]

    async def transcribe(self, wav: bytes) -> str:
        settings = self.settings
        try:
            response = await self.client.post(
                settings.stt_url,
                files={"file": ("speech.wav", wav, "audio/wav")},
                data={"model": settings.stt_model, "language": settings.stt_language},
                timeout=TRANSCRIBE_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
        except httpx.ConnectError:
            raise VoiceError("Speech recognition is not running.") from None
        except httpx.HTTPError:
            raise VoiceError("Speech recognition failed.") from None
        return response.json().get("text", "").strip()

    def mcp_servers(self) -> dict:
        """How Claude Code should start each extra tool module."""
        project = Path(__file__).resolve().parent.parent
        servers = {}
        for name, entry in self.settings.brain_mcp.items():
            if isinstance(entry, dict):
                servers[name] = {
                    "type": "http",
                    "url": entry["url"],
                    "headers": entry.get("headers", {}),
                }
            else:
                servers[name] = {
                    "command": sys.executable,
                    "args": ["-m", entry, "--config", str(self.settings.config_path)],
                    "env": {"PYTHONPATH": str(project)},
                }
        return servers

    def with_context(
        self, text: str, dashboard: str | None, typed: bool = False, quiet: bool = False
    ) -> str:
        """What was said, preceded by what Claude should know about this moment.

        This goes in the message rather than the system prompt because a resumed
        conversation keeps the system prompt it started with.
        """
        now = datetime.now().astimezone()
        context = f"It is {now:%A, %B %-d, %Y, %-I:%M %p %Z}."
        if dashboard and is_valid_name(dashboard):
            context += f" The display is showing the dashboard named '{dashboard}'."
        if typed:
            context += (
                " This request was typed, not spoken, and your reply will be shown on"
                " screen and not said aloud; the person cannot talk or listen just now."
            )
        elif quiet:
            context += (
                " The person has turned your voice off on this display: your reply will"
                " be read on screen, not heard."
            )
        # A new conversation starts with the notes kept from earlier ones.
        notes = self.read_notes() if self.session_id is None else ""
        if notes:
            name = self.settings.notes_path.name
            context += f" Your notes from earlier conversations ({name}):\n{notes}\n"
        return f"[{context}]\n\n{text}"

    async def ask(
        self, text: str, dashboard: str | None, typed: bool = False, quiet: bool = False
    ) -> AsyncIterator[tuple[str, str]]:
        """Claude's reply to `text`, as it happens: ("text", a piece of the
        reply as it is written) and ("activity", what he has started doing,
        in a few words) each time he uses a tool."""
        settings = self.settings
        command = [
            "claude", "-p", self.with_context(text, dashboard, typed, quiet),
            "--model", settings.brain_model,
            "--append-system-prompt", settings.system_prompt,
            "--strict-mcp-config",
            "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--tools", *(settings.brain_tools or [""]),
        ]  # fmt: skip
        allowed = [*settings.brain_tools, *(f"mcp__{name}" for name in settings.brain_mcp)]
        if allowed:
            command += ["--allowedTools", *allowed]
        if settings.brain_mcp:
            command += ["--mcp-config", json.dumps({"mcpServers": self.mcp_servers()})]
        if settings.brain_denied:
            command += ["--disallowedTools", *settings.brain_denied]
        if self.session_id is not None:
            command += ["--resume", self.session_id]
        settings.brain_workdir.mkdir(parents=True, exist_ok=True)
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=settings.brain_workdir,
            env=clean_environment(),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=STREAM_LINE_LIMIT,
        )
        # Claude answers in one or more messages. A request that needs work
        # produces several: a first line, running commentary between tool
        # calls, and a closing summary. Only the first and the last are passed
        # on; a later message is held until it is known to be the last.
        message_number = 0
        held = ""
        seen_tools: set[str] = set()
        try:
            async for line in process.stdout:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                kind = message.get("type")
                if kind == "system" and message.get("subtype") == "init":
                    self.session_id = message.get("session_id")
                elif kind == "stream_event":
                    event = message["event"]
                    delta = event.get("delta", {})
                    if event.get("type") == "message_start":
                        message_number += 1
                        held = ""
                    elif delta.get("type") == "text_delta":
                        if message_number == 1:
                            yield "text", delta["text"]
                        else:
                            held += delta["text"]
                    elif event.get("type") == "message_delta":
                        if message_number == 1:
                            # Ends the opening sentence so it is spoken now
                            # rather than when more text arrives.
                            yield "text", " "
                        elif held and delta.get("stop_reason") != "tool_use":
                            yield "text", f"{held} "
                        held = ""
                elif kind == "assistant":
                    # A finished piece of a message; a tool call in it is the
                    # next thing he is doing.
                    for block in message.get("message", {}).get("content", []):
                        if block.get("type") == "tool_use" and block.get("id") not in seen_tools:
                            seen_tools.add(block.get("id"))
                            yield (
                                "activity",
                                describe_activity(block.get("name", ""), block.get("input") or {}),
                            )
                elif kind == "result" and message.get("is_error"):
                    self.session_id = None
                    raise VoiceError("I could not think of an answer just now.")
        finally:
            if process.returncode is None:
                process.kill()
            await process.wait()

    async def speech_event(self, sentence: str) -> dict | None:
        spoken = MARKUP.sub("", sentence).strip()
        if not spoken:
            return None
        audio = await asyncio.to_thread(self.speaker.speak, spoken)
        return {"type": "audio", "format": "wav", "data": base64.b64encode(audio).decode()}

    async def turn_with_notices(
        self,
        recording: bytes,
        dashboard: str | None = None,
        must_hear: re.Pattern | None = None,
        typed: str | None = None,
        quiet: bool = False,
    ) -> AsyncIterator[dict]:
        """The events of `turn`, with a "working" event whenever it has been quiet
        for a while. Closing this stream stops the turn, Claude included, so
        whoever is listening can always call a halt."""
        events: asyncio.Queue[dict | None] = asyncio.Queue()

        async def run() -> None:
            try:
                async for event in self.turn(recording, dashboard, must_hear, typed, quiet):
                    events.put_nowait(event)
            finally:
                events.put_nowait(None)

        task = asyncio.create_task(run())
        try:
            while True:
                try:
                    event = await asyncio.wait_for(events.get(), WORKING_NOTICE_SECONDS)
                except TimeoutError:
                    yield {"type": "working"}
                    continue
                if event is None:
                    return
                yield event
        finally:
            task.cancel()

    async def turn(
        self,
        recording: bytes,
        dashboard: str | None = None,
        must_hear: re.Pattern | None = None,
        typed: str | None = None,
        quiet: bool = False,
    ) -> AsyncIterator[dict]:
        """Events for one exchange: transcript, text deltas, audio per sentence, done.

        Anything that goes wrong arrives as a single error event. With
        `must_hear`, words that do not match it end the turn with a single
        "nothing" event and Claude is never asked. With `typed`, those words
        are the request, the recording is ignored, and the reply is not
        spoken: no audio events are sent. With `quiet` (the display has his
        voice turned off) the request is still heard, and the reply is not
        spoken either.
        """
        async with self.lock:
            try:
                if typed is not None:
                    heard = typed.strip()
                else:
                    wav = await to_wav(recording)
                    heard = await self.transcribe(wav) if holds_speech(wav) else ""
                if must_hear is not None and not must_hear.search(heard):
                    yield {"type": "nothing"}
                    return
                if not HAS_WORDS.search(heard):
                    raise VoiceError("I did not catch that.")
                yield {"type": "transcript", "text": heard}
                if time.time() - self.last_turn_at > self.settings.idle_reset_seconds:
                    self.session_id = None
                    self.exchanges = []
                pending = ""
                reply = ""
                steps = 0
                silent = typed is not None or quiet
                async for kind, delta in self.ask(heard, dashboard, typed is not None, quiet):
                    if kind == "activity":
                        steps += 1
                        yield {"type": "activity", "text": delta, "step": steps}
                        continue
                    reply += delta
                    yield {"type": "text", "delta": delta}
                    if silent:
                        continue
                    sentences, pending = split_sentences(pending + delta)
                    for sentence in sentences:
                        event = await self.speech_event(sentence)
                        if event:
                            yield event
                event = None if silent else await self.speech_event(pending)
                if event:
                    yield event
                self.last_turn_at = time.time()
                self.exchanges.append(
                    {
                        "heard": heard[:MAX_EXCHANGE_CHARS],
                        "reply": reply.strip()[:MAX_EXCHANGE_CHARS],
                        "at": self.last_turn_at,
                        "typed": typed is not None,
                    }
                )
                del self.exchanges[:-MAX_EXCHANGES]
                self.save_state()
                yield {"type": "done", "steps": steps}
            except VoiceError as error:
                yield {"type": "error", "message": str(error)}
