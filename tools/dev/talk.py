"""Say something to Clank the way a display would, and print what happens.

    uv run python tools/dev/talk.py "what's the weather?"
    uv run python tools/dev/talk.py --wake "Hey Clank, set a timer for one minute"
    uv run python tools/dev/talk.py --typed "what's on the home dashboard?"

The words are spoken by a synthetic voice and sent through the real route, so
this exercises speech recognition, Clank himself, his tools and his speech.
By default they go to /api/voice/turn, as a tapped request does. With --wake
they are streamed to /ws/listen as a microphone would send them, so the wake
phrase and the end of the request must both be detected; start the text with
"Hey Clank". With --typed they are sent as text to /api/voice/text, as the
display's keyboard does: no speech is recognised or made, which is the quickest
way to test Clank himself rather than his voice.

With --wake, "//" in the text is a pause to think, of --pause seconds, to see
that a request is not cut off there: "Hey Clank, what's the weather // tomorrow?"

It prints what was heard, what Clank replied, how long each stage took and
which tools he used. A real conversation is changed by this: Clank does what
he is asked, and the dashboards, alarms or calendar change accordingly.
"""

import argparse
import asyncio
import glob
import io
import json
import subprocess
import sys
import time
import wave
from datetime import datetime
from pathlib import Path

import httpx

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))

from desk_display.config import load_settings
from desk_display.speech import create_speaker


def speak(text: str, settings) -> bytes:
    """The words as a WAV file, in a voice that is not Clank's own."""
    kokoro = settings.config_path.parent / ".cache" / "kokoro"
    if (kokoro / "kokoro-v1.0.onnx").is_file():
        return create_speaker("kokoro", kokoro, "af_heart", 1.0).speak(text)
    return create_speaker("pocket", kokoro, "alba", 1.0).speak(text)


def as_microphone(wav: bytes) -> bytes:
    """A WAV file as the raw 16 kHz 16-bit sound a display's microphone sends."""
    return subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-i", "-", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
        input=wav, capture_output=True, check=True,
    ).stdout  # fmt: skip


class Report:
    def __init__(self) -> None:
        self.started = time.time()
        self.reply = ""
        self.audio = 0

    def take(self, event: dict) -> bool:
        """Print what an event says. True once the turn is over."""
        kind = event["type"]
        at = f"{time.time() - self.started:5.1f}s"
        if kind == "transcript":
            print(f"{at}  heard: {event['text']}")
        elif kind == "text":
            if not self.reply.strip() and event["delta"].strip():
                print(f"{at}  first words of the reply")
            self.reply += event["delta"]
        elif kind == "activity":
            print(f"{at}  doing: {event['text']}")
        elif kind == "audio":
            self.audio += 1
            if self.audio == 1:
                print(f"{at}  first speech")
        elif kind == "wake":
            print(f"{at}  wake phrase heard")
        elif kind == "heard":
            print(f"{at}  request ended")
        elif kind == "more":
            print(f"{at}  not over after all: more is being said")
        elif kind == "nothing":
            print(f"{at}  nothing: no request followed, or it was a false wake")
            return True
        elif kind == "error":
            print(f"{at}  error: {event['message']}")
            return True
        elif kind == "done":
            by = {"quick": "the quick model", "full": "the full model"}.get(event.get("model"), "")
            print(
                f"{at}  done; {self.audio} sentences spoken" + (f"; answered by {by}" if by else "")
            )
            return True
        return False


async def tapped(
    base: str, wav: bytes, dashboard: str, report: Report, quiet: bool = False
) -> None:
    url = f"{base}/api/voice/turn?dashboard={dashboard}&width=800&height=1186"
    # As a display sends it when Clank's voice has been turned off there.
    url += "&quiet=1" if quiet else ""
    headers = {"Origin": base, "Content-Type": "audio/wav"}
    async with (
        httpx.AsyncClient(timeout=600) as client,
        client.stream("POST", url, content=wav, headers=headers) as response,
    ):
        if response.status_code != 200:
            print(f"The server said {response.status_code}.")
            return
        async for line in response.aiter_lines():
            if line and report.take(json.loads(line)):
                return


async def typed(base: str, text: str, dashboard: str, report: Report) -> None:
    body = {"text": text, "dashboard": dashboard, "width": 800, "height": 1186}
    async with (
        httpx.AsyncClient(timeout=600) as client,
        client.stream(
            "POST", f"{base}/api/voice/text", json=body, headers={"Origin": base}
        ) as response,
    ):
        if response.status_code != 200:
            print(f"The server said {response.status_code}.")
            return
        async for line in response.aiter_lines():
            if line and report.take(json.loads(line)):
                return


async def woken(base: str, said: bytes, dashboard: str, report: Report) -> None:
    import websockets

    # Quiet first, for longer than the two seconds the phrase model looks at:
    # a real microphone has been open long before anyone speaks.
    sound = bytes(32000 * 3) + said + bytes(32000 * 8)
    address = base.replace("http", "ws", 1) + "/ws/listen"
    async with websockets.connect(address, max_size=None) as socket:
        await socket.send(
            json.dumps({"type": "view", "dashboard": dashboard, "width": 800, "height": 1186})
        )
        over = asyncio.Event()

        async def listen() -> None:
            async for message in socket:
                if report.take(json.loads(message)):
                    over.set()

        listener = asyncio.create_task(listen())
        # A tenth of a second of sound every tenth of a second, as a display does.
        for start in range(0, len(sound), 3200):
            if over.is_set():
                break
            await socket.send(sound[start : start + 3200])
            await asyncio.sleep(0.1)
        try:
            await asyncio.wait_for(over.wait(), 600)
        except TimeoutError:
            print("No answer: the wake phrase was not heard.")
        listener.cancel()


def tool_line(name: str, given: dict) -> str:
    """A call in one short line: the tool, and the most telling thing it was given."""
    keys = ("url", "query", "file_path", "name", "dashboard", "package", "time", "pattern")
    detail = next((str(given[key]) for key in keys if given.get(key)), "")
    detail = detail.replace(str(PROJECT) + "/", "")
    return f"{name.replace('mcp__', '')}({detail[:70]})"


def tools_used(settings, since: float) -> list[str]:
    """The tools Clank called, read from the record of the conversation: his
    own (brain.py) when his model is at an endpoint, Claude Code's otherwise."""
    try:
        session = json.loads((settings.cache_dir / "voice-session.json").read_text())["session_id"]
    except (OSError, ValueError, KeyError):
        return []
    used = []
    own = settings.voice.sessions_dir / f"{session}.json"
    if own.is_file():
        for message in json.loads(own.read_text(encoding="utf-8"))["messages"]:
            if message.get("at", 0) >= since:
                used += [tool_line(c["name"], c["arguments"]) for c in message.get("calls", [])]
        return used
    for path in glob.glob(str(Path.home() / ".claude" / "projects" / "*" / f"{session}.jsonl")):
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            try:
                entry = json.loads(line)
                at = datetime.fromisoformat(entry["timestamp"]).timestamp()
            except (ValueError, KeyError, AttributeError):
                continue
            content = (entry.get("message") or {}).get("content")
            if at < since or not isinstance(content, list):
                continue
            for block in content:
                if block.get("type") == "tool_use":
                    used.append(tool_line(block["name"], block.get("input", {})))
    return used


def main() -> None:
    parser = argparse.ArgumentParser(description="Say something to Clank and print what happens.")
    parser.add_argument("text")
    parser.add_argument(
        "--wake", action="store_true", help="send it as a microphone would, through the wake phrase"
    )
    parser.add_argument(
        "--typed", action="store_true", help="send it as typed text; nothing is spoken"
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="a tapped request from a display with Clank's voice turned off",
    )
    parser.add_argument("--pause", type=float, default=1.8, help="how long each // lasts")
    parser.add_argument("--dashboard", default="home", help="the dashboard the display is showing")
    args = parser.parse_args()
    settings = load_settings(PROJECT / "config.toml")
    base = f"http://{settings.hosts[0]}:{settings.port}"
    report = Report()
    if args.typed:
        print(f"typed: {args.text}")
        asyncio.run(typed(base, args.text, args.dashboard, report))
    elif args.wake and "//" in args.text:
        print(f"said, stopping to think for {args.pause} s at each //: {args.text}")
        pieces = [as_microphone(speak(piece.strip(), settings)) for piece in args.text.split("//")]
        silence = bytes(int(args.pause * 16000) * 2)
        asyncio.run(woken(base, silence.join(pieces), args.dashboard, report))
    else:
        wav = speak(args.text, settings)
        with wave.open(io.BytesIO(wav)) as spoken:
            print(f"said ({spoken.getnframes() / spoken.getframerate():.1f} s): {args.text}")
        if args.wake:
            asyncio.run(woken(base, as_microphone(wav), args.dashboard, report))
        else:
            asyncio.run(tapped(base, wav, args.dashboard, report, args.quiet))
    print(f"\nClank: {report.reply.strip() or '(nothing)'}")
    used = tools_used(settings, report.started - 1)
    print(
        f"\ntools ({len(used)}):" + "".join(f"\n  {tool}" for tool in used)
        if used
        else "\ntools: none"
    )


if __name__ == "__main__":
    main()
