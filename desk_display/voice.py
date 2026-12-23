"""Voice turns: a recording goes in; the words heard, the reply and its speech come out.

  recording -> ffmpeg (to 16 kHz WAV) -> speech-to-text server -> brain -> speech

The reply is streamed: each sentence is spoken as soon as Claude has written it.

The brain is Claude Code (`claude -p`), or a model at any address with Clank's
own workings round it (brain.py), as the config says; "Claude" below is
whichever of them it is. Both have the same tools, rules and conversation.

Claude runs headless in the folder named in the config (the project itself, so
a spoken request can change dashboards, widgets and code). It gets only the
tools the config lists, the config's deny rules, and only the MCP servers the config names. Edits
outside that folder are refused because nothing is there to approve them.
"""

import asyncio
import base64
import contextlib
import copy
import io
import json
import os
import re
import secrets
import sys
import tempfile
import time
import wave
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path

import httpx
import numpy

from desk_display import reflexes
from desk_display.aloud import aloud
from desk_display.brain import Asked, Brain, BrainError, Thinker, is_own, new_session
from desk_display.cards import card_from
from desk_display.dashboards import is_valid_name
from desk_display.memory import shown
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
# How many of them a brain that takes over in the middle is told of.
MAX_RECALLED = 10
# How long a Claude Code started ahead of a request waits for it (`warm_up`).
WARM_SECONDS = 90
# "Say that again" is answered from the last reply for this long after it.
REPEAT_SECONDS = 600

# Looking something up takes several seconds, and to someone across the room
# they are silent ones. Where the first thing he does is one of these, he says
# a word or two before going quiet.
LOOKING = {
    "WebSearch": "Let me look that up.",
    "WebFetch": "Let me look that up.",
    "mcp__calendar__list_events": "Let me check your calendar.",
    "mcp__drive__search_files": "Let me look in your Drive.",
    "mcp__drive__recent_files": "Let me look in your Drive.",
    "mcp__drive__read_file": "Let me read it.",
    "mcp__workshop__list_sources": "One moment.",
    "mcp__workshop__read_source": "One moment.",
    "mcp__workshop__read_history": "One moment.",
    "mcp__workshop__brief": "One moment.",
    "mcp__workshop__weather": "Let me check the forecast.",
    "mcp__workshop__mcp_call_tool": "Let me look that up.",
}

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
    "mcp__workshop__read_history": "Looking back through the history",
    "mcp__workshop__brief": "Gathering the day",
    "mcp__workshop__weather": "Checking the forecast",
    "mcp__workshop__show_card": "Putting a card together",
    "mcp__workshop__reload_sources": "Loading the new source",
    "mcp__workshop__check_dashboard": "Checking the layout",
    "mcp__workshop__preview": "Drawing a preview",
    "mcp__workshop__show_dashboard": "Bringing it on screen",
    "mcp__workshop__zoom_graph": "Looking closer",
    "mcp__workshop__look_at_screen": "Looking at the screen",
    "mcp__workshop__use_screen": "Finding it on screen",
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
    "mcp__drive__search_files": "Searching your Drive",
    "mcp__drive__recent_files": "Looking at your recent files",
    "mcp__drive__list_folder": "Looking in your Drive",
    "mcp__drive__read_file": "Reading a file",
    "mcp__drive__create_doc": "Writing a new document",
    "mcp__drive__create_sheet": "Making a new spreadsheet",
    "mcp__drive__add_to_doc": "Adding to a document",
    "mcp__drive__replace_in_doc": "Changing a document",
    "mcp__drive__rewrite_doc": "Rewriting a document",
    "mcp__drive__write_cells": "Changing a spreadsheet",
    "mcp__drive__add_rows": "Adding to a spreadsheet",
    "mcp__memory__remember": "Making a note of it",
    "mcp__memory__recall": "Thinking back",
    "mcp__memory__change": "Making a note of it",
    "mcp__memory__forget": "Forgetting it",
    "mcp__alarms__set_alarm": "Setting an alarm",
    "mcp__alarms__set_reminder": "Setting a reminder",
    "mcp__alarms__add_time": "Changing the timer",
    "mcp__alarms__stopwatch": "Using the stopwatch",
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


# The tool whose call is itself what the display is sent (see cards.py).
SHOW_CARD = "mcp__workshop__show_card"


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
# A link as a written reply has it, [its name](its address): only the name is said.
LINK = re.compile(r"\[([^\]]+)\]\([^)\s]+\)")
# What a typed request is told of how its reply may look.
WRITTEN_NOTE = (
    " This request was typed, and your reply will be read on screen and not said aloud. So"
    " for this reply the rules for speech are looser: it may run to a short paragraph or two"
    " where the question deserves it, several things may be a short list with each line"
    " starting '- ', a word or two may be **bold**, and a page worth opening may be given as"
    " a link, [its name](https://its.address), using only addresses you have really seen."
    " Write figures as figures. Still no headings, tables, code, emoji or file paths, and a"
    " plain question still gets a plain sentence."
)
# A reply of only this word is shown and not spoken: Clank gives it when the
# person can already hear or see that what they asked for was done.
NOTHING_TO_SAY = re.compile(r"done[.!]?", re.IGNORECASE)
# What Claude replies when he was woken, or overheard, and judges that the
# words were not meant for him. It is never shown or said: the turn ends as
# if nothing had been heard.
NOT_FOR_ME = "(not for me)"
UNSURE_NOTE = (
    " You were woken, but the words heard do not clearly begin with your name: they may be"
    " someone talking to somebody else, or a television. Speech-to-text often garbles"
    " 'Hey Clank' at the start of a request (as 'I think like', 'Make like', 'Hey Clark',"
    " 'Blake'), so ignore odd words there. If what follows reads as a request or a question"
    f" to you, answer as usual. If it does not, reply with exactly {NOT_FOR_ME} and nothing"
    " else, and do nothing."
)
# What he is told of words heard, with no wake phrase, just after a reply.
FOLLOW_NOTE = (
    " These words were heard without your name, in the few seconds after your last reply."
    " They are for you only if they plainly carry on the conversation with you: a follow-up"
    " question, a correction, an answer, a further request. People talking among themselves,"
    " a television, or a remark not addressed to you are not; nor is a bare 'thanks' or"
    f" 'okay', which needs no answer. If they are not for you, reply with exactly {NOT_FOR_ME}"
    " and nothing else, and do nothing."
)
# Added when the wake phrase stopped him in the middle of working or speaking.
INTERRUPTED_NOTE = (
    " You were in the middle of an earlier request, working or speaking, when you were"
    " woken, and were stopped there. What you had already changed stays changed. The first"
    " words heard may be the end of your own sentence, picked up by the microphone: ignore"
    " them."
)
# What the record of a conversation shows as his reply to a request he was
# stopped in the middle of.
CUT_OFF = "(He was stopped before he finished this.)"
# Words in his own mouth that the wake phrase model can take for the phrase:
# a "hey" or "hi", an L before a hard C, K or G ("like", "clock", "Clank"),
# and words that begin as Clank does. Of forty test sentences, none without
# one of these came near waking him as heard in a room; several with did.
SOUNDS_LIKE_WAKE = re.compile(
    r"\bh(?:ey|i)\b|l[aeiouy]+r?[ckg]|\b[ckgq]l|\bbl[ae]|\bqu", re.IGNORECASE
)
# Said after the wake phrase to stop him, and nothing more: needs no reply.
STOP_WORDS = re.compile(
    r"^(?:stop|stop it|stop that|stop talking|cancel|cancel that|never ?mind|forget it|"
    r"quiet|be quiet|shut up|enough|that's enough|that is enough|that's all|that is all)$"
)


def only_stop(heard: str) -> bool:
    """Whether the words, after a wake phrase however it was written down,
    are only an order to stop."""
    words = re.findall(r"[a-z']+", heard.lower())
    return any(STOP_WORDS.match(" ".join(words[skip:])) for skip in range(min(len(words), 4)))


# The same way out when the words did begin with his name: a wake can still
# be a television saying something like it.
WOKEN_NOTE = (
    " You were woken by your name. In the rare case that the words are plainly not a"
    " request or a question to you (a television, people talking among themselves), reply"
    f" with exactly {NOT_FOR_ME} and nothing else, and do nothing."
)


# What the quick model replies when a request is more than it may do: the
# same request is then given to the full model, in the same conversation. It
# is never shown or said.
HAND_OVER = "(hand over)"
# And what it replies, asked something while the full model is at a long piece
# of work, when what was said is about that work: to do it otherwise, or not.
NEW_PLAN = "(change of plan)"
STOP_WORK = "(stop the work)"
QUICK_NOTE = (
    " You are answering as the quick version of yourself, so that people are not kept"
    " waiting: you can answer, look things up and use the tools you have. You cannot edit"
    " or write any file, so you cannot build or change a dashboard, a widget, a source or"
    " an alert, or undo a change; nor can you look at or press inside an app"
    " on the tablet. If the request needs any of that, or working something out over many"
    " steps, or a tool you find you may not use, do not attempt it and do not explain:"
    f" reply with exactly {HAND_OVER} and nothing else, and the fuller version of you takes"
    " the request from there. Decide that before doing anything else."
)
# What the full model is told: notes above may sit earlier in the conversation.
FULL_NOTE = " You have all your tools for this request, whatever was said earlier of handing over."
HANDED_NOTE = (
    " The quick version of you saw this request first and passed it to you; it is given"
    " again below. Carry it out."
)


@dataclass(frozen=True)
class Mind:
    """One of the things Clank can think with, as a person may pick it on a
    display: Claude Code, or a model at an endpoint they have listed."""

    # "claude-code", or the endpoint's name.
    name: str
    model: str
    thinker: Thinker | None
    quick_model: str
    quick_thinker: Thinker | None

    def describe(self) -> dict:
        """What a display shows of it. Never an address or a key."""
        title = self.model.rsplit("/", 1)[-1] if self.thinker else "Claude Code"
        about = f"At the endpoint {self.name}" if self.thinker else self.model
        if self.quick_model:
            quick = self.quick_thinker.name if self.quick_thinker else self.quick_model
            about += f", with {quick} taking requests first"
        return {"name": self.name, "title": title, "about": about}


@dataclass(frozen=True)
class VoiceSettings:
    enabled: bool
    # Any OpenAI-compatible /v1/audio/transcriptions endpoint.
    stt_url: str
    stt_model: str
    stt_language: str
    brain_model: str
    # Where that model is, if it is at an endpoint; None for Claude Code.
    brain_thinker: Thinker | None
    # A faster model that takes each request first, with fewer tools, and
    # hands over to `brain_model` what it may not do. Empty: no such model,
    # and `brain_model` answers everything.
    quick_model: str
    quick_thinker: Thinker | None
    # Everything he can think with, and the name of the one he does.
    minds: tuple[Mind, ...]
    mind: str
    # For a model at an endpoint: another that looks at pictures for it if it
    # cannot, the MCP server that searches the web for it, and where its
    # conversations are kept.
    eyes: Thinker | None
    search: dict | None
    sessions_dir: Path
    # Whether the plainest requests ("pause", "set a timer for ten minutes")
    # are done at once by the server, with no model asked (reflexes.py).
    reflexes: bool
    quick_tools: list[str]
    # Which of the extra tools it has: {server: [tool names]}, ["*"] for all.
    quick_mcp: dict[str, list[str]]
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
    # The voice's character: semitones higher or lower, and how much of a
    # metallic ring it has, 0 to 1 (see speech.py).
    tts_pitch: float
    tts_robot: float
    max_recording_bytes: int

    def thinking_with(self, name: str) -> "VoiceSettings":
        """The same settings with another of `minds`, or as they are if
        there is none of that name."""
        for mind in self.minds:
            if mind.name == name:
                return replace(
                    self,
                    mind=mind.name,
                    brain_model=mind.model,
                    brain_thinker=mind.thinker,
                    quick_model=mind.quick_model,
                    quick_thinker=mind.quick_thinker,
                )
        return self


def picked_mind(cache_dir: Path) -> str:
    """What a person last picked on a display; empty if they never have."""
    try:
        picked = json.loads((cache_dir / MIND_FILE).read_text(encoding="utf-8"))["mind"]
    except (OSError, ValueError, KeyError, TypeError):
        return ""
    return picked if isinstance(picked, str) else ""


def keep_mind(cache_dir: Path, name: str) -> None:
    """Keep what a person picked, in the cache folder, which Clank can
    neither read nor write. One short name, written over the last."""
    scratch = cache_dir / f"{MIND_FILE}.tmp"
    scratch.write_text(json.dumps({"mind": name}) + "\n", encoding="utf-8")
    scratch.replace(cache_dir / MIND_FILE)


class VoiceError(Exception):
    """A voice turn could not be completed; the message is fit to show the user."""


class BrainDown(VoiceError):
    """What he thinks with cannot answer anybody until something is put right."""


def plain_words(text: str) -> str:
    """A written reply with its markup taken off: fit to say, or to put in a
    notification."""
    return MARKUP.sub("", LINK.sub(r"\1", text)).strip()


def why_no_answer(said: str) -> VoiceError:
    """What to tell the person when Claude Code gave an error in place of a
    reply. "I could not think of an answer" was all they used to be told, and
    they asked the same thing three times while Claude was signed out."""
    words = said.lower()
    if re.search(r"log ?in|sign(?:ed)? ?(?:in|out)|oauth|authenticat|api key|\b401\b", words):
        return BrainDown(
            "Claude is signed out on the computer I run on. Someone needs to sign in there"
            " again, and then I can answer."
        )
    if re.search(
        r"usage limit|limit reached|hit your .*limit|out of .*usage|credit balance", words
    ):
        until = re.search(r"resets? (?:at )?([^.\n·|]{2,40})", said, re.IGNORECASE)
        return VoiceError(
            "Claude's usage limit has been reached"
            + (
                f". It resets {until.group(1).strip()}."
                if until
                else ", so I cannot think just now."
            )
        )
    if re.search(r"overloaded|rate.?limit|\b(?:429|5\d\d)\b", words):
        return VoiceError("Claude is too busy to answer just now. Try again in a minute.")
    if re.search(r"connect|network|enotfound|econn|fetch failed|timed? ?out|internet", words):
        return VoiceError("I cannot reach Claude just now: the internet may be down here.")
    return VoiceError("Something went wrong while I was thinking. Please ask me again.")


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


# How long Claude Code is given to answer the check made after a start.
BRAIN_CHECK_SECONDS = 90
# What a person picked for him to think with (see keep_mind).
MIND_FILE = "thinks-with.json"

# What Claude is given when the passphrase was all that was said.
GAVE_PASSPHRASE = "(The person gave their passphrase and said nothing else.)"
# The name under which Claude's tools are handed `pass_token`.
PASS_VARIABLE = "CLANK_PASS"
# The address of the display the person is talking through, for the tools
# that open that device's other apps.
DEVICE_VARIABLE = "CLANK_DEVICE"
# Said when the request before came from a phone and this one does not.
# The `shell` of a request that came from no display at all: a shortcut on
# the person's phone that takes down what they say and reads the reply out.
AWAY = "away"
AWAY_NOTE = (
    " This request did not come from a display: a shortcut on the person's phone took"
    " down what they said and will read your reply aloud to them. They may be in a car"
    " or another room and cannot see a display, so answer in words alone, briefly, and"
    " do not send them to look at one unless they ask for something to be shown."
    " Nothing can be opened on the phone this way."
)
# How many plain requests done without Claude he is told of when next asked.
MAX_ASIDES = 6

LEFT_PHONE_NOTE = (
    " This request did not come from the person's phone: they are at another display"
    " now, and the tablet tools act on the tablet again."
)
# Said with every request that comes from a phone.
PHONE_NOTE = (
    " The person is talking to you through their phone, an iPhone, and not the tablet:"
    " keep what you show fit for a small upright screen. The tablet tools act on the"
    " phone here. open_link, open_app and search_app open the phone's own apps;"
    " list_apps gives the apps you can name there, though it cannot tell which are"
    " installed, and its names stand in for packages. Nothing can look or press"
    " inside another app on a phone, so open the app as close to the thing as a link"
    " gets and say in a few words what to tap; the phone leaves you when the app"
    " opens, and come_back cannot bring it back."
)


# Said to the quick model when it answers while the full one is at work.
BESIDE_NOTE = (
    " You are in the middle of a longer piece of work for them, and it goes on by itself"
    ' while you answer this. They asked: "{asked}". It began {ago} ago, and just now you'
    " were at this step: {doing}. If they ask how it is going, tell them from this in a"
    " sentence, as something you yourself are doing. Otherwise answer what they ask and say"
    " nothing of the work. If what they say now changes that piece of work (a correction, an"
    f" addition to it, another way to do it), reply with exactly {NEW_PLAN} and nothing else."
    f" If they want it stopped or given up, reply with exactly {STOP_WORK} and nothing else."
    f" If they ask for something else that you cannot do here, reply with exactly {HAND_OVER}:"
    " it is then done as soon as this work is finished."
)
# What he says to a request that waits for the work in hand.
LATER = "I'll do that as soon as I've finished this."


class VoiceAssistant:
    def __init__(
        self, settings: VoiceSettings, client: httpx.AsyncClient, state_path: Path
    ) -> None:
        self.settings = settings
        self.client = client
        # What thinks when the model is at an endpoint and not Claude Code's.
        self.brain = Brain(client, settings.sessions_dir)
        # Where the conversation in progress is remembered, so restarting the
        # server does not make Claude forget what it was in the middle of.
        self.state_path = state_path
        self.lock = asyncio.Lock()
        self.session_id: str | None = None
        # Whether the conversation in progress has been handed to the full
        # model. It stays there until the conversation ends: what follows a
        # piece of building is usually more of it.
        self.full = False
        self.last_turn_at = 0.0
        # The conversation in progress, for a display to show again after its
        # panel has been closed: [{heard, reply, at, typed}], oldest first.
        self.exchanges: list[dict] = []
        # The display the request in hand came from: {client, shell}.
        self.device: dict = {}
        # Whether the request before this one came from a phone.
        self.was_on_phone = False
        # Set by the server: rules that deny Claude's tools more than the
        # config does just now, and words for him about why (see locks.py).
        self.kept_out: Callable[[], tuple[list[str], str]] = lambda: ([], "")
        # Also set by the server: whether Claude may be told a dashboard is
        # the one in view, and what finds the person's passphrase in their
        # words. Once it is heard he is let in to what is locked until the
        # conversation ends; `pass_token` is what his tools then show the
        # server, new each time and never shown to him.
        self.may_see: Callable[[str], bool] = lambda name: True
        # Also set by the server: the names of the sources it has loaded.
        self.source_names: Callable[[], list[str]] = list
        # And what he has in mind when a conversation begins: the weather and
        # the calendar for the next days, in words, so that the questions
        # asked most are answered with nothing looked up.
        self.at_hand: Callable[[], Awaitable[str]] | None = None
        self.known = ""
        # Also set by the server: where on a dashboard a device is, in words.
        self.on_screen: Callable[[str, str], str] = lambda client, dashboard: ""
        # Also set by the server: the same with the dashboard's name, and where
        # that was when he last replied, so that he is told to look again.
        self.whereabouts: Callable[[str], str] = lambda client: ""
        self.left_at = ""
        # Also set by the server: what does a plain request at once
        # (reflexes.py). It is given the request, the dashboard in view and
        # the device, and answers with the reply, or None to leave it to
        # Claude. `asides` are those done since he last replied, as (what
        # was asked, what was answered), for him to be told of.
        self.reflex: Callable[[reflexes.Reflex, str | None, dict], Awaitable[str | None]] | None = (
            None
        )
        self.asides: list[tuple[str, str]] = []
        # The request Claude is at work on, from the moment it is his until
        # his reply is kept: what to remember if he is cut off before then.
        self.in_hand: dict | None = None
        # The full model's work, while it is at it: {asked, began, doing,
        # client, task}. Until it is done, what else is asked is answered by
        # `side`, a second self with a conversation of its own; `beside` is
        # what that one is told of the work.
        self.work: dict | None = None
        self.side: VoiceAssistant | None = None
        self.beside = ""
        # One sentence is made into speech at a time.
        self.mouth = asyncio.Lock()
        # How many of `asides` he was told of with the request in hand.
        self.told = 0
        # A Claude Code started before its request was known, and what it was
        # started with: it serves only a request that would start it so.
        self.warm: asyncio.subprocess.Process | None = None
        self.warm_command: list[str] = []
        self.warming = asyncio.Lock()
        self.cooling: asyncio.TimerHandle | None = None
        # What he says before going quiet to look something up (see LOOKING).
        self.looking = ""
        # Set by the server: told when Claude cannot answer anybody.
        self.brain_down: Callable[[], None] = lambda: None
        self.passphrase: re.Pattern | None = None
        self.let_in = False
        self.pass_token = ""
        self.load_state()
        self.speaker = create_speaker(
            settings.tts_engine,
            settings.tts_model_dir,
            settings.tts_voice,
            settings.tts_speed,
            settings.tts_pitch,
            settings.tts_robot,
        )

    def load_state(self) -> None:
        try:
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            self.session_id = state["session_id"]
            self.full = bool(state.get("full", False))
            self.last_turn_at = float(state["last_turn_at"])
            self.exchanges = list(state.get("exchanges", []))
        except (OSError, ValueError, KeyError, TypeError):
            return

    def save_state(self) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        state = {
            "session_id": self.session_id,
            "full": self.full,
            "last_turn_at": self.last_turn_at,
            "exchanges": self.exchanges,
        }
        self.state_path.write_text(json.dumps(state), encoding="utf-8")

    async def brain_answers(self, settings: VoiceSettings | None = None) -> bool:
        """Whether what he thinks with answers at all, asked as a request asks
        it: Claude Code found and signed in, or the endpoint up, and each
        model there. Asked once after a start, in conversations of their own
        that nothing else joins. With `settings`, whether those would answer,
        before he is changed over to them."""
        settings = settings or self.settings
        models = {
            (settings.brain_model, settings.brain_thinker),
            (settings.quick_model, settings.quick_thinker),
        }
        asked = [
            self.brain.answers(thinker) if thinker else self.model_answers(model)
            for model, thinker in models
            if model
        ]
        return all(await asyncio.gather(*asked))

    async def model_answers(self, model: str) -> bool:
        settings = self.settings
        try:
            process = await asyncio.create_subprocess_exec(
                "claude", "-p", "Reply with the one word: ready",
                "--model", model,
                "--strict-mcp-config", "--tools", "",
                "--output-format", "json",
                cwd=settings.brain_workdir,
                env=clean_environment(),
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )  # fmt: skip
        except OSError:
            return False
        try:
            output, _ = await asyncio.wait_for(process.communicate(), BRAIN_CHECK_SECONDS)
        except TimeoutError:
            process.kill()
            await process.wait()
            return False
        try:
            return process.returncode == 0 and not json.loads(output).get("is_error")
        except (ValueError, AttributeError):
            return False

    async def hears(self, wav: bytes, word: str) -> bool:
        """Whether speech-to-text finds `word` in a recording that has it: a
        real request to it, which also has it warm for the first person who
        speaks. Any words at all would not do: it makes some up from silence."""
        try:
            return word.lower() in (await self.transcribe(wav)).lower()
        except VoiceError:
            return False

    def forget(self) -> None:
        """Start afresh at the next request: what was read in the conversation
        in progress should not be carried on (a dashboard has been locked)."""
        self.session_id = None
        self.exchanges = []
        self.lock_out()
        self.save_state()

    def lock_out(self) -> None:
        """The conversation in which the passphrase was given is over."""
        self.let_in = False
        self.pass_token = ""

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
        return shown(notes, self.settings.notes_max_chars)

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

    def quick_now(self) -> bool:
        """Whether the next request goes to the quick model first. Not once
        the conversation has been handed over, and not while Claude is let in
        to what is locked: that is for the model trusted with it."""
        if self.beside:
            return True
        return bool(self.settings.quick_model) and not self.full and not self.let_in

    def at_work_for(self, client: str) -> bool:
        """Whether a long piece of work is under way that this display asked
        for, and other things can be asked meanwhile."""
        return self.other_self() is not None and self.work["client"] == client

    def other_self(self) -> "VoiceAssistant | None":
        """The self that answers while this one is at a long piece of work, or
        None when there is no such work, or nobody to do it: no quick model,
        or he has been let in to what is locked, which only the full model is
        trusted with."""
        if self.work is None or not self.settings.quick_model or self.let_in:
            return None
        if self.side is None:
            side = copy.copy(self)
            side.lock, side.warming = asyncio.Lock(), asyncio.Lock()
            side.session_id = side.in_hand = side.warm = side.cooling = side.work = None
            side.warm_command, side.asides, side.full = [], [], False
            side.exchanges, side.last_turn_at = list(self.exchanges), time.time()
            side.save_state = lambda: None
            self.side = side
        minutes = round((time.time() - self.work["began"]) / 60)
        self.side.beside = BESIDE_NOTE.format(
            asked=self.work["asked"][:600].replace('"', "'"),
            ago="less than a minute" if minutes < 1 else f"about {minutes} min",
            doing=self.work["doing"],
        )
        return self.side

    def stop_work(self) -> None:
        """Stop the long piece of work, whoever asked for it."""
        if self.work is not None:
            self.work["task"].cancel()

    def mcp_servers(self, quick: bool = False) -> dict:
        """How Claude Code should start each extra tool module."""
        project = Path(__file__).resolve().parent.parent
        servers = {}
        for name, entry in self.settings.brain_mcp.items():
            if quick and name not in self.settings.quick_mcp:
                continue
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
                    "env": {
                        "PYTHONPATH": str(project),
                        **({PASS_VARIABLE: self.pass_token} if self.let_in else {}),
                        DEVICE_VARIABLE: str(self.device.get("client", "")),
                    },
                }
        return servers

    def with_context(
        self,
        text: str,
        dashboard: str | None,
        typed: bool = False,
        quiet: bool = False,
        note: str = "",
    ) -> str:
        """What was said, preceded by what Claude should know about this moment.

        This goes in the message rather than the system prompt because a resumed
        conversation keeps the system prompt it started with.
        """
        now = datetime.now().astimezone()
        context = f"It is {now:%A, %B %-d, %Y, %-I:%M %p %Z}."
        if dashboard and is_valid_name(dashboard) and self.may_see(dashboard):
            context += f" The display is showing the dashboard named '{dashboard}'."
            client = str(self.device.get("client", ""))
            context += self.on_screen(client, dashboard)
            now_at = self.whereabouts(client)
            if self.session_id is not None and self.left_at and now_at != self.left_at:
                context += (
                    " That is not what was on screen when you last replied: what you saw then"
                    ' is gone. "This" and "here" now mean what is showing now: look_at_screen before'
                    " you say anything of it, and answer about that and not the last one."
                )
        if self.device.get("shell") == AWAY:
            context += AWAY_NOTE
        elif typed:
            context += WRITTEN_NOTE
        elif quiet:
            context += (
                " The person has turned your voice off on this display: your reply will"
                " be read on screen, not heard."
            )
        if self.device.get("shell") == "phone":
            context += PHONE_NOTE
        elif self.was_on_phone:
            context += LEFT_PHONE_NOTE
        context += self.kept_out()[1]
        self.told = len(self.asides)
        if self.asides and self.session_id is not None:
            done = "; ".join(f'"{asked}" (answered: "{said}")' for asked, said in self.asides)
            context += (
                " Since your last reply these were asked and answered without you, by the"
                f" display server or by the quick version of yourself: {done}."
            )
        context += note
        # And with the names of what is live here, so that he goes straight to
        # the weather he has instead of asking what there is, or the web.
        names = self.source_names() if self.session_id is None else []
        if names:
            context += (
                " These live sources are loaded and are read at once, by name, with the"
                " workshop's read_source; where one covers what is asked, use it and not the"
                f" web, which is much slower: {', '.join(names)}."
            )
        if self.known and self.session_id is None:
            context += f" What you know without looking, as of now. {self.known}"
        # A new conversation starts with the notes kept from earlier ones.
        notes = self.read_notes() if self.session_id is None else ""
        if notes:
            name = self.settings.notes_path.name
            context += f" What you remember from earlier conversations ({name}):\n{notes}\n"
        return f"[{context}]\n\n{text}"

    async def ask(
        self,
        text: str,
        dashboard: str | None,
        typed: bool = False,
        quiet: bool = False,
        note: str = "",
        quick: bool = False,
    ) -> AsyncIterator[tuple[str, str]]:
        """Claude's reply to `text`, as it happens: ("text", a piece of the
        reply as it is written) and ("activity", what he has started doing,
        in a few words) each time he uses a tool. With `quick`, the quick
        model is asked, with the fewer tools it is allowed."""
        settings = self.settings
        thinker = settings.quick_thinker if quick else settings.brain_thinker
        tools = settings.quick_tools if quick else settings.brain_tools
        if self.session_id is not None and (
            not self.brain.knows(self.session_id) if thinker else is_own(self.session_id)
        ):
            # The conversation so far was with the other kind of brain, which
            # keeps its own record of it: this one is told what was said.
            self.session_id = None
        self.known = ""
        if self.session_id is None and self.at_hand is not None:
            with contextlib.suppress(Exception):
                self.known = await self.at_hand()
        if self.session_id is None:
            # Or it was cut short by an error. Empty where there was none.
            note += self.said_so_far()
        if thinker:
            async for event in self.ask_endpoint(
                thinker, self.with_context(text, dashboard, typed, quiet, note), tools, quick
            ):
                yield event
            return
        # Taken before the conversation has a name: a new one is told the notes.
        message = self.with_context(text, dashboard, typed, quiet, note)
        process = await self.start_claude(quick)
        finished = False
        # Claude answers in one or more messages. A request that needs work
        # produces several: a first line, running commentary between tool
        # calls, and a closing summary. Only the first and the last are passed
        # on; a later message is held until it is known to be the last.
        message_number = 0
        held = ""
        seen_tools: set[str] = set()
        try:
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                process.stdin.write(
                    json.dumps(
                        {"type": "user", "message": {"role": "user", "content": message}}
                    ).encode()
                    + b"\n"
                )
                await process.stdin.drain()
                process.stdin.close()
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
                            self.looking = LOOKING.get(block.get("name", ""), "")
                            yield (
                                "activity",
                                describe_activity(block.get("name", ""), block.get("input") or {}),
                            )
                            if block.get("name") == SHOW_CARD:
                                yield "card", block.get("input") or {}
                elif kind == "result":
                    finished = True
                    if message.get("is_error"):
                        raise self.lost(why_no_answer(str(message.get("result") or "")))
            if not finished:
                # It ended without a word about why.
                raise self.lost(why_no_answer(""))
        finally:
            if process.returncode is None:
                process.kill()
            await process.wait()

    def lost(self, error: VoiceError) -> VoiceError:
        """An answer could not be had, so the conversation as Claude keeps it
        is over. The next request begins a new one that is told what was said,
        unless some of that was let in by the passphrase."""
        self.session_id = None
        if self.let_in:
            self.exchanges = []
        self.lock_out()
        if isinstance(error, BrainDown):
            self.brain_down()
        return error

    def claude_command(self, quick: bool) -> list[str]:
        """How Claude Code is started for a request, which it then reads."""
        settings = self.settings
        tools = settings.quick_tools if quick else settings.brain_tools
        command = [
            "claude", "-p",
            "--model", settings.quick_model if quick else settings.brain_model,
            "--append-system-prompt", settings.system_prompt,
            "--strict-mcp-config",
            "--input-format", "stream-json",
            "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--tools", *(tools or [""]),
        ]  # fmt: skip
        servers = self.mcp_servers(quick)
        if quick:
            # Tool by tool: one not named here is refused when it is tried.
            allowed = list(tools)
            for name in servers:
                names = settings.quick_mcp[name]
                allowed += (
                    [f"mcp__{name}"] if "*" in names else [f"mcp__{name}__{t}" for t in names]
                )
        else:
            allowed = [*tools, *(f"mcp__{name}" for name in servers)]
        if allowed:
            command += ["--allowedTools", *allowed]
        if servers:
            command += ["--mcp-config", json.dumps({"mcpServers": servers})]
        denied = [*settings.brain_denied, *self.kept_out()[0]]
        if denied:
            command += ["--disallowedTools", *denied]
        if self.session_id is not None:
            command += ["--resume", self.session_id]
        return command

    async def launch(self, command: list[str]) -> asyncio.subprocess.Process:
        workdir = self.settings.brain_workdir
        workdir.mkdir(parents=True, exist_ok=True)
        return await asyncio.create_subprocess_exec(
            *command,
            cwd=workdir,
            env=clean_environment(),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=STREAM_LINE_LIMIT,
        )

    async def start_claude(self, quick: bool) -> asyncio.subprocess.Process:
        """A Claude Code ready to be asked: the one already waiting, if it was
        started just as this request needs it, or a new one."""
        command = self.claude_command(quick)
        async with self.warming:
            waiting, self.warm = self.warm, None
            fits = waiting is not None and command == self.warm_command
        if fits and waiting.returncode is None:
            return waiting
        self.end(waiting)
        return await self.launch(command)

    def end(self, process: asyncio.subprocess.Process | None) -> None:
        if process is not None and process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                process.kill()

    async def warm_up(self, device: dict | None = None) -> None:
        """Someone has begun to speak, or to type: start Claude Code now, so
        that it is there by the time they finish. Starting it and his tools
        takes over a second, which every request used to wait through. One
        that no request comes for is ended after a while."""
        if self.lock.locked() and (side := self.other_self()):
            await side.warm_up(device)
            return
        if self.lock.locked() or not self.settings.enabled:
            # At work: the conversation it would take up is not finished.
            return
        if self.settings.brain_thinker:
            return
        self.freshen()
        quick = self.quick_now()
        if quick and self.settings.quick_thinker:
            return
        before, self.device = self.device, device or self.device
        try:
            command = self.claude_command(quick)
        finally:
            self.device = before
        async with self.warming:
            if (
                self.warm is None
                or self.warm.returncode is not None
                or command != self.warm_command
            ):
                self.end(self.warm)
                self.warm = None
                try:
                    self.warm = await self.launch(command)
                except OSError:
                    return
                self.warm_command = command
        if self.cooling is not None:
            self.cooling.cancel()
        self.cooling = asyncio.get_running_loop().call_later(WARM_SECONDS, self.cool)

    def cool(self) -> None:
        """End the Claude Code that was waiting for a request."""
        waiting, self.warm = self.warm, None
        self.end(waiting)

    def freshen(self) -> None:
        """Let go of a conversation that has been quiet too long to go on with."""
        if time.time() - self.last_turn_at > self.settings.idle_reset_seconds:
            self.session_id = None
            self.exchanges = []
            self.lock_out()
        if self.session_id is None:
            self.full = False

    def last_reply(self) -> str | None:
        """What he last said, if it was lately and there is anything to say again."""
        if not self.exchanges or time.time() - self.last_turn_at > REPEAT_SECONDS:
            return None
        said = self.exchanges[-1]["reply"].strip()
        return None if said == CUT_OFF or NOTHING_TO_SAY.fullmatch(said) else said or None

    def said_so_far(self) -> str:
        """The conversation in progress, in words, for a brain new to it."""
        if not self.exchanges:
            return ""
        said = "\n".join(
            f"Person: {one['heard'][:600]}\nYou: {one['reply'][:600]}"
            for one in self.exchanges[-MAX_RECALLED:]
        )
        return f" This conversation is already going on; so far:\n{said}\n"

    async def ask_endpoint(
        self, thinker: Thinker, text: str, tools: list[str], quick: bool
    ) -> AsyncIterator[tuple[str, str]]:
        """The same as `ask`, of a model at an endpoint."""
        settings = self.settings
        if self.session_id is None:
            self.session_id = new_session()
        asked = Asked(
            thinker=thinker,
            text=text,
            system_prompt=settings.system_prompt,
            folder=settings.brain_workdir,
            tools=tools,
            servers=self.mcp_servers(quick),
            allowed=settings.quick_mcp if quick else None,
            denied=[*settings.brain_denied, *self.kept_out()[0]],
            session_id=self.session_id,
            eyes=settings.eyes,
            search=settings.search,
        )
        try:
            async for kind, value in self.brain.ask(asked):
                if kind == "tool":
                    self.looking = LOOKING.get(value[0], "")
                yield ("activity", describe_activity(*value)) if kind == "tool" else (kind, value)
                if kind == "tool" and value[0] == SHOW_CARD:
                    yield "card", value[1]
        except BrainError as error:
            raise self.lost(VoiceError(str(error))) from None

    async def speech_event(self, sentence: str) -> dict | None:
        spoken = plain_words(sentence).removeprefix("- ").strip()
        if not spoken:
            return None
        async with self.mouth:
            audio = await asyncio.to_thread(self.speaker.speak, aloud(spoken))
        return {
            "type": "audio",
            "format": "wav",
            "data": base64.b64encode(audio).decode(),
            # Whether his own voice, saying this, might be taken for the wake
            # phrase: the display says so as it plays, and the server does
            # not listen for the phrase meanwhile.
            "risky": bool(SOUNDS_LIKE_WAKE.search(spoken)),
        }

    async def turn_with_notices(self, recording: bytes, *given, **named) -> AsyncIterator[dict]:
        """The events of `turn`, with a "working" event whenever it has been quiet
        for a while. Closing this stream stops the turn, Claude included, so
        whoever is listening can always call a halt."""
        events: asyncio.Queue[dict | None] = asyncio.Queue()

        async def run() -> None:
            try:
                async for event in self.turn(recording, *given, **named):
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
        named: re.Pattern | None = None,
        doubt: str = "",
        interrupted: bool = False,
        device: dict | None = None,
        words: str | None = None,
        later: bool = False,
    ) -> AsyncIterator[dict]:
        """The events of one exchange, as `exchange` gives them. While he is at
        a long piece of work the request is answered beside it, by the quick
        model, and the work goes on. One that is about the work stops it, and
        he takes it up again with what was said ("instead" goes first, for the
        display to let go of what was under way). One that needs the full
        model waits its turn: with `later` (a display that can hold on to it,
        and whose own work this is) it is given back as a "later" event, to be
        asked again when the work is done; otherwise it waits here."""
        side = self.other_self() if self.lock.locked() else None
        shown = False
        if side is not None:
            began = time.time()
            told = None
            exchange = side.exchange(
                recording, dashboard, must_hear, typed, quiet, named, doubt, False, device, words
            )
            async with contextlib.aclosing(exchange):
                async for event in exchange:
                    if event["type"] == "beside":
                        told = event
                        break
                    if event["type"] == "done":
                        self.take_aside(side, began)
                    yield event
            if told is None:
                return
            heard, what = told["heard"], told["what"]
            silent = typed is not None or quiet
            if what == STOP_WORK:
                yield {"type": "instead"}
                self.stop_work()
                async for event in self.say(heard, "Stopped.", silent):
                    yield event
                return
            if what == HAND_OVER and later and self.at_work_for((device or {}).get("client", "")):
                yield {"type": "later", "text": heard, "aloud": typed is None}
                async for event in self.say(heard, LATER, silent, keep=False):
                    yield event
                return
            if what == NEW_PLAN and self.work is not None:
                yield {"type": "instead"}
                self.stop_work()
                interrupted = True
            elif what == HAND_OVER:
                yield {"type": "activity", "text": "Finishing something else first", "step": 1}
            # It is his now, and there is no more doubt that it was meant for
            # him, unless the words were never judged (the passphrase).
            shown = what != "words"
            must_hear, named, doubt = None, None, ""
            typed, words = (heard, None) if typed is not None else (None, heard)
        exchange = self.exchange(
            recording, dashboard, must_hear, typed, quiet, named, doubt, interrupted, device,
            words, shown,
        )  # fmt: skip
        async with contextlib.aclosing(exchange):
            async for event in exchange:
                yield event

    async def say(
        self, heard: str, said: str, silent: bool, keep: bool = True
    ) -> AsyncIterator[dict]:
        """A reply of the server's own to a request already shown."""
        yield {"type": "text", "delta": said}
        event = None if silent else await self.speech_event(said)
        if event:
            yield event
        if keep:
            self.keep_exchange(heard, said, silent)
            self.asides = [*self.asides, (heard[:200], said)][-MAX_ASIDES:]
        yield {"type": "done", "steps": 0, "model": "none"}

    def apart(self, dashboard: str | None) -> dict:
        """A mark on what was said to a display showing something locked: it
        is no part of what he may look into in his free time (own_time.py)."""
        locked = dashboard and is_valid_name(dashboard) and not self.may_see(dashboard)
        return {"apart": True} if locked or self.let_in else {}

    def keep_exchange(
        self,
        heard: str,
        reply: str,
        typed: bool,
        card: dict | None = None,
        apart: bool = False,
    ) -> None:
        self.last_turn_at = time.time()
        self.exchanges.append(
            {
                "heard": heard[:MAX_EXCHANGE_CHARS],
                "reply": reply.strip()[:MAX_EXCHANGE_CHARS],
                "at": self.last_turn_at,
                "typed": typed,
                **({"card": card} if card else {}),
                **({"apart": True} if apart else {}),
            }
        )
        del self.exchanges[:-MAX_EXCHANGES]
        with contextlib.suppress(OSError):
            self.save_state()

    def take_aside(self, side: "VoiceAssistant", began: float) -> None:
        """What was asked and answered beside the work belongs to the one
        conversation, and he is told of it when he is next asked something."""
        last = side.exchanges[-1] if side.exchanges else None
        if last is None or last["at"] < began:
            return
        self.keep_exchange(
            last["heard"], last["reply"], last["typed"], last.get("card"), "apart" in last
        )
        self.asides = [*self.asides, (last["heard"][:200], last["reply"][:300])][-MAX_ASIDES:]

    async def exchange(
        self,
        recording: bytes,
        dashboard: str | None = None,
        must_hear: re.Pattern | None = None,
        typed: str | None = None,
        quiet: bool = False,
        named: re.Pattern | None = None,
        doubt: str = "",
        interrupted: bool = False,
        device: dict | None = None,
        words: str | None = None,
        shown: bool = False,
    ) -> AsyncIterator[dict]:
        """Events for one exchange: transcript, text deltas, audio per sentence, done.

        Anything that goes wrong arrives as a single error event. With
        `must_hear`, words that do not match it end the turn with a single
        "nothing" event and Claude is never asked. With `typed`, those words
        are the request, the recording is ignored, and the reply is not
        spoken: no audio events are sent. With `quiet` (the display has his
        voice turned off) the request is still heard, and the reply is not
        spoken either. Nor is a reply of the one word "Done", which Clank
        gives when the result speaks for itself.

        With `doubt`, it is not certain the words were meant for Clank: he is
        told so in those words, and may answer NOT_FOR_ME, on which the turn
        ends with a single "nothing" event, having shown and said nothing.
        Until he has plainly begun to answer or to act, every event is held
        back. With `named` as well, words that match it (they begin with his
        name) are given the milder WOKEN_NOTE in place of `doubt`. With
        `interrupted`, the wake phrase stopped work he was doing: he is told,
        and words that only say to stop end the turn the same quiet way. With
        `words`, the recording has already been written down, as those, and
        with `shown` the display has them already.

        In the self that answers beside a long piece of work, a request that
        is not for it ends with a "beside" event, for `turn` to act on.
        """
        async with self.lock:
            self.was_on_phone = self.device.get("shell") == "phone"
            self.device = device or {}
            # Words that may not have been for him, and nothing done about
            # them yet: if that fails, it is not said aloud to the room.
            overheard = bool(doubt)
            try:
                if typed is not None:
                    heard = typed.strip()
                elif words is not None:
                    heard = words
                else:
                    wav = await to_wav(recording)
                    heard = await self.transcribe(wav) if holds_speech(wav) else ""
                if must_hear is not None and not must_hear.search(heard):
                    yield {"type": "nothing"}
                    return
                if not HAS_WORDS.search(heard):
                    if doubt:
                        # Woken by a sound with no words in it.
                        yield {"type": "nothing"}
                        return
                    raise VoiceError("I did not catch that.")
                if interrupted and only_stop(heard):
                    # He was told to stop, and has been: nothing to add.
                    yield {"type": "nothing"}
                    return
                unsure = bool(doubt)
                is_named = named is not None and bool(named.search(heard))
                overheard = unsure and not is_named
                self.freshen()
                if self.beside and only_stop(heard):
                    yield {"type": "beside", "what": STOP_WORK, "heard": heard}
                    return
                if self.beside and self.passphrase and self.passphrase.search(heard):
                    # Only the full model may be let in, once it is free.
                    yield {"type": "beside", "what": "words", "heard": heard}
                    return
                if self.passphrase is not None and self.passphrase.search(heard):
                    # The passphrase lets Claude in for this conversation. It
                    # is taken out of the words here, so that it is not shown
                    # on a display, kept with the conversation or given to him.
                    self.let_in = True
                    self.pass_token = secrets.token_urlsafe(24)
                    heard = " ".join(self.passphrase.sub(" ", heard).split()) or GAVE_PASSPHRASE
                # A request so plain that the server does it itself. Only
                # where the words were plainly for him: tapped, typed, or
                # begun with the wake phrase, never ones overheard after a reply.
                found = None
                if (
                    self.reflex is not None
                    and self.settings.reflexes
                    and heard != GAVE_PASSPHRASE
                    and (not doubt or named is not None)
                ):
                    found = reflexes.read(heard)
                if found and found.kind == "repeat":
                    said = self.last_reply()
                else:
                    said = await self.reflex(found, dashboard, self.device) if found else None
                if said == reflexes.NOTHING and doubt:
                    # "Never mind", or "stop" with nothing to stop.
                    yield {"type": "nothing"}
                    return
                if said:
                    yield {"type": "transcript", "text": heard}
                    yield {"type": "text", "delta": said}
                    if typed is None and not quiet and said != reflexes.DONE:
                        for sentence in SENTENCE_END.split(said):
                            event = await self.speech_event(sentence)
                            if event:
                                yield event
                    self.last_turn_at = time.time()
                    self.exchanges.append(
                        {
                            "heard": heard[:MAX_EXCHANGE_CHARS],
                            "reply": said,
                            "at": self.last_turn_at,
                            "typed": typed is not None,
                            **self.apart(dashboard),
                        }
                    )
                    del self.exchanges[:-MAX_EXCHANGES]
                    self.asides = [*self.asides, (heard[:200], said)][-MAX_ASIDES:]
                    self.save_state()
                    yield {"type": "done", "steps": 0, "model": "none"}
                    return
                # While it is not known whether the words were for him, what
                # would be sent is kept here instead.
                held: list[dict] = []
                decided = not unsure

                def sent(event: dict) -> list[dict]:
                    if decided:
                        return [event]
                    held.append(event)
                    return []

                if shown:
                    pass
                elif is_named:
                    # Words that begin with his name are shown at once: that
                    # they were not for him after all is too rare to make
                    # everybody wait to see what he heard.
                    yield {"type": "transcript", "text": heard}
                else:
                    for event in sent({"type": "transcript", "text": heard}):
                        yield event
                pending = ""
                reply = ""
                steps = 0
                # What he shows beside his reply (cards.py).
                card: dict | None = None
                silent = typed is not None or quiet
                self.in_hand = {"heard": heard, "typed": typed is not None}
                note = (WOKEN_NOTE if is_named else doubt) if unsure else ""
                note += INTERRUPTED_NOTE if interrupted else ""
                note += self.beside
                signals = (HAND_OVER, NEW_PLAN, STOP_WORK) if self.beside else (HAND_OVER,)
                while True:
                    quick = self.quick_now()
                    if not quick:
                        self.side = None
                        self.work = {
                            "asked": heard,
                            "began": time.time(),
                            "doing": "thinking it through",
                            "client": self.device.get("client", ""),
                            "task": asyncio.current_task(),
                        }
                        if self.other_self() is not None:
                            # From here other things may be asked meanwhile.
                            yield {"type": "job"}
                    extra = QUICK_NOTE if quick else FULL_NOTE if self.settings.quick_model else ""
                    # Text not yet passed on: the quick model's, while it may
                    # still turn out to be HAND_OVER.
                    unsent = ""
                    async for kind, delta in self.ask(
                        heard, dashboard, typed is not None, quiet, note + extra, quick
                    ):
                        if kind == "card":
                            card = card_from(delta if isinstance(delta, dict) else {})
                            if card and self.device.get("shell") != AWAY:
                                yield {"type": "card", "card": card}
                            continue
                        if kind == "text":
                            reply += delta
                        said = reply.strip().lower()
                        if not decided and (
                            kind == "activity"
                            or (
                                said
                                and not NOT_FOR_ME.startswith(said)
                                and not said.startswith(NOT_FOR_ME)
                            )
                        ):
                            # He is answering, or acting: the words were for him.
                            decided, overheard = True, False
                            for event in held:
                                yield event
                            held = []
                        if kind == "activity":
                            steps += 1
                            if self.work is not None:
                                self.work["doing"] = delta
                            yield {"type": "activity", "text": delta, "step": steps}
                            if steps == 1 and self.looking and not (silent or said):
                                event = await self.speech_event(self.looking)
                                if event:
                                    yield event
                            continue
                        if quick and any(
                            one.startswith(said) or said.startswith(one) for one in signals
                        ):
                            unsent += delta
                            continue
                        delta, unsent = unsent + delta, ""
                        for event in sent({"type": "text", "delta": delta}):
                            yield event
                        if silent:
                            continue
                        if not decided or NOTHING_TO_SAY.fullmatch(reply.strip()):
                            # Held back until it is known whether more follows.
                            pending = reply
                            continue
                        sentences, pending = split_sentences(pending + delta)
                        for sentence in sentences:
                            event = await self.speech_event(sentence)
                            if event:
                                yield event
                    signal = next((one for one in signals if quick and one in reply.lower()), "")
                    if not signal:
                        break
                    if self.beside:
                        self.in_hand = None
                        yield {"type": "beside", "what": signal, "heard": heard}
                        return
                    # More than the quick model may do: the same request goes
                    # to the full one, which keeps the conversation from here.
                    self.full = True
                    reply = pending = ""
                    note += HANDED_NOTE
                    steps += 1
                    yield {"type": "activity", "text": "Thinking it through", "step": steps}
                if not decided:
                    # Not meant for him, by his own judgment.
                    self.in_hand = None
                    yield {"type": "nothing"}
                    return
                if NOTHING_TO_SAY.fullmatch(reply.strip()):
                    silent = True
                if not reply.strip():
                    raise VoiceError("I stopped before I had an answer. Please ask me again.")
                event = None if silent else await self.speech_event(pending)
                if event:
                    yield event
                self.last_turn_at = time.time()
                self.left_at = self.whereabouts(str(self.device.get("client", "")))
                # He has now been told of whatever was done without him.
                self.asides = self.asides[self.told :]
                self.work = None
                self.exchanges.append(
                    {
                        "heard": heard[:MAX_EXCHANGE_CHARS],
                        "reply": reply.strip()[:MAX_EXCHANGE_CHARS],
                        "at": self.last_turn_at,
                        "typed": typed is not None,
                        **({"card": card} if card else {}),
                        **self.apart(dashboard),
                    }
                )
                del self.exchanges[:-MAX_EXCHANGES]
                self.in_hand = None
                self.save_state()
                yield {"type": "done", "steps": steps, "model": "quick" if quick else "full"}
            except VoiceError as error:
                self.in_hand = None
                if typed is None and not quiet and not overheard:
                    # Said as well as shown: whoever asked aloud may be across
                    # the room, and silence is no answer.
                    with contextlib.suppress(Exception):
                        event = await self.speech_event(str(error))
                        if event:
                            yield event
                yield {"type": "error", "message": str(error)}
            finally:
                if not self.beside:
                    if self.side is not None:
                        self.side.cool()
                    self.work = self.side = None
                self.keep_cut_off()

    def keep_cut_off(self) -> None:
        """Remember a request he was stopped in the middle of: by the wake
        phrase, a tap, or the server going down. It used to leave no trace:
        the conversation it began was not written down until a reply was,
        so after a restart he had never heard of it, and the display's
        record of the conversation did not show it had been asked."""
        cut, self.in_hand = self.in_hand, None
        if cut is None or self.session_id is None:
            return
        self.last_turn_at = time.time()
        self.exchanges.append(
            {
                "heard": cut["heard"][:MAX_EXCHANGE_CHARS],
                "reply": CUT_OFF,
                "at": self.last_turn_at,
                "typed": cut["typed"],
            }
        )
        del self.exchanges[:-MAX_EXCHANGES]
        with contextlib.suppress(OSError):
            self.save_state()
