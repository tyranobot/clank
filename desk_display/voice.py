"""Voice turns: a recording goes in; the words heard, the reply and its speech come out.

  recording -> ffmpeg (to 16 kHz WAV) -> speech-to-text server -> claude -p -> speech

The reply is streamed: each sentence is spoken as soon as Claude has written it.

Claude runs headless in the folder named in the config (the project itself, so
a spoken request can change dashboards, widgets and code). It gets only the
tools the config lists, the config's deny rules, and no MCP servers. Edits
outside that folder are refused because nothing is there to approve them.
"""

import asyncio
import base64
import json
import os
import re
import tempfile
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import httpx

from desk_display.dashboards import is_valid_name
from desk_display.speech import create_speaker

CONVERT_TIMEOUT_SECONDS = 30
TRANSCRIBE_TIMEOUT_SECONDS = 60
STREAM_LINE_LIMIT = 4 * 1024 * 1024
SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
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
    system_prompt: str
    # A pause this long starts a fresh conversation.
    idle_reset_seconds: float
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


class VoiceAssistant:
    def __init__(self, settings: VoiceSettings, client: httpx.AsyncClient) -> None:
        self.settings = settings
        self.client = client
        self.lock = asyncio.Lock()
        self.session_id: str | None = None
        self.last_turn_at = 0.0
        self.speaker = create_speaker(
            settings.tts_engine, settings.tts_model_dir, settings.tts_voice, settings.tts_speed
        )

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

    def with_context(self, text: str, dashboard: str | None) -> str:
        """What was said, preceded by what Claude should know about this moment.

        This goes in the message rather than the system prompt because a resumed
        conversation keeps the system prompt it started with.
        """
        now = datetime.now().astimezone()
        context = f"It is {now:%A, %B %-d, %Y, %-I:%M %p %Z}."
        if dashboard and is_valid_name(dashboard):
            context += f" The display is showing the dashboard named '{dashboard}'."
        return f"[{context}]\n\n{text}"

    async def ask(self, text: str, dashboard: str | None) -> AsyncIterator[str]:
        """Claude's reply to `text`, in pieces as it is written."""
        settings = self.settings
        command = [
            "claude", "-p", self.with_context(text, dashboard),
            "--model", settings.brain_model,
            "--append-system-prompt", settings.system_prompt,
            "--strict-mcp-config",
            "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--tools", *(settings.brain_tools or [""]),
        ]  # fmt: skip
        if settings.brain_tools:
            command += ["--allowedTools", *settings.brain_tools]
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
        spoke = False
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
                    if delta.get("type") == "text_delta":
                        yield delta["text"]
                        spoke = True
                    elif event.get("type") == "content_block_start" and spoke:
                        # Text resuming after a tool call starts a new sentence.
                        yield " "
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

    async def turn(self, recording: bytes, dashboard: str | None = None) -> AsyncIterator[dict]:
        """Events for one exchange: transcript, text deltas, audio per sentence, done.

        Anything that goes wrong arrives as a single error event.
        """
        async with self.lock:
            try:
                heard = await self.transcribe(await to_wav(recording))
                if not heard:
                    raise VoiceError("I did not catch that.")
                yield {"type": "transcript", "text": heard}
                if time.time() - self.last_turn_at > self.settings.idle_reset_seconds:
                    self.session_id = None
                pending = ""
                async for delta in self.ask(heard, dashboard):
                    yield {"type": "text", "delta": delta}
                    sentences, pending = split_sentences(pending + delta)
                    for sentence in sentences:
                        event = await self.speech_event(sentence)
                        if event:
                            yield event
                event = await self.speech_event(pending)
                if event:
                    yield event
                self.last_turn_at = time.time()
                yield {"type": "done"}
            except VoiceError as error:
                yield {"type": "error", "message": str(error)}
