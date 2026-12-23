"""Get Clank ready on a new computer, or find out what is wrong on an old one.

    ./clank setup     first time: install, make the settings file, fetch models
    ./clank doctor    any time: check every part and say how to mend what fails

Run through the `clank` script at the top of the project, which finds `uv`
first. Everything here is checked the way Clank will use it, and every
failure comes with the next thing to do, in plain words. Nothing here is
specific to one operating system; where the cure differs, each is given.
"""

import asyncio
import json
import os
import shutil
import socket
import subprocess
import sys
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))

# The general models Clank's hearing needs beside his own wake phrase model:
# small, public, and fetched once. Sizes are checked so that a page of text
# saved in a model's place is not taken for one.
HEARING_MODELS = {
    "melspectrogram.onnx": (
        "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/melspectrogram.onnx",
        1087958,
    ),
    "embedding_model.onnx": (
        "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/embedding_model.onnx",
        1326578,
    ),
    "silero_vad.onnx": (
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
        643854,
    ),
}
DOWNLOAD_SECONDS = 60
CLAUDE_SECONDS = 90
# Where the server looks for programs when `clank start` starts it.
SERVER_PATH = [
    str(Path.home() / ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
]


class Report:
    """What was checked, printed as it goes, and how it came out."""

    def __init__(self) -> None:
        self.failed = 0
        self.warned = 0

    def ok(self, what: str) -> None:
        print(f"  ok     {what}")

    def note(self, what: str, *how: str) -> None:
        """Something that works without it, but is worth knowing."""
        self.warned += 1
        print(f"  note   {what}")
        for line in how:
            print(f"           {line}")

    def fix(self, what: str, *how: str) -> None:
        """Something Clank cannot work without."""
        self.failed += 1
        print(f"  FIX    {what}")
        for line in how:
            print(f"           {line}")


def find(program: str) -> str | None:
    return shutil.which(program, path=os.pathsep.join(SERVER_PATH))


def answers(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


def read_json(url: str) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=4) as reply:
            return json.load(reply)
    except (OSError, ValueError):
        return None


def check_programs(report: Report) -> None:
    if find("ffmpeg"):
        report.ok("ffmpeg, which turns a recording into what speech-to-text reads")
    else:
        report.fix(
            "ffmpeg is not installed",
            "macOS: brew install ffmpeg",
            "Linux: sudo apt install ffmpeg (or your system's own way)",
        )


def check_claude_code(report: Report) -> None:
    claude = find("claude")
    if not claude:
        report.fix(
            "Claude Code is not installed: Clank thinks with it",
            "Install it from https://claude.com/claude-code, then run `claude` once and sign in.",
            "Or have him think with another model: 'Another brain' in docs/operations.md.",
        )
        return
    # Asked as the server asks, without the variables of any session this was
    # started from, so that a sign-in that has lapsed shows here and not later.
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "ANTHROPIC"))}
    try:
        done = subprocess.run(
            [claude, "-p", "Reply with the one word: ready", "--tools", "", "--output-format", "json"],
            capture_output=True, text=True, timeout=CLAUDE_SECONDS, env=env, check=False,
            stdin=subprocess.DEVNULL, cwd=PROJECT,
        )  # fmt: skip
        fine = done.returncode == 0 and not json.loads(done.stdout).get("is_error")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        fine = False
    if fine:
        report.ok("Claude Code, signed in and answering")
    else:
        report.fix(
            "Claude Code is installed but did not answer",
            "Run `claude` in a terminal and sign in, then try again.",
        )


def check_brain(report: Report, settings) -> None:
    """Whether what Clank thinks with can do what he needs: Claude Code, or a
    model at an endpoint, which is made to use a tool and look at a picture."""
    voice = settings.voice
    asked = [(voice.brain_model, voice.brain_thinker), (voice.quick_model, voice.quick_thinker)]
    if any(model and thinker is None for model, thinker in asked):
        check_claude_code(report)
    thinkers = dict.fromkeys(thinker for _model, thinker in asked if thinker)
    if not thinkers:
        return

    import httpx

    from desk_display.brain import Brain

    async def examine(thinker) -> dict[str, str]:
        async with httpx.AsyncClient() as client:
            return await Brain(client, voice.sessions_dir).examine(thinker)

    for thinker in thinkers:
        found = asyncio.run(examine(thinker))
        where = f"[endpoints.{thinker.endpoint.name}] in config.local.toml"
        if found["answers"]:
            report.fix(
                f"the model {thinker.name} did not answer: {found['answers']}",
                f"Look at the url, protocol and api_key under {where}, and at the model's name.",
            )
            continue
        report.ok(f"the model {thinker.name} answers")
        if found["tools"]:
            report.fix(
                f"the model {thinker.name} did not use a tool when asked to: {found['tools']}",
                "Without tools Clank can only talk. Turn on tool calling where the model is",
                f'served, or set tool_calls = "text" under {where}.',
            )
        else:
            report.ok(f"the model {thinker.name} uses tools")
        if thinker.endpoint.sees and found["sees"]:
            report.fix(
                f"the model {thinker.name} cannot see pictures: {found['sees']}",
                f"Set sees = false under {where}, and name a model that can under",
                "[voice.brain.eyes], so that he can still look at his screen.",
            )
        elif not thinker.endpoint.sees and voice.eyes is None:
            report.note(
                f"the model {thinker.name} cannot see, and no other looks for it",
                "Name one that can under [voice.brain.eyes] in config.local.toml. Until then he",
                "cannot look at the screen, at his previews or into the tablet's apps.",
            )
        else:
            report.ok("he can see pictures")
    if voice.eyes and any(not thinker.endpoint.sees for thinker in thinkers):
        found = asyncio.run(examine(voice.eyes))
        if found.get("sees", found["answers"]):
            report.fix(f"the model that looks at pictures, {voice.eyes.name}, could not see one")
    if voice.search is None:
        report.note(
            "no web search is set up for a model at an endpoint",
            "Name an MCP server that searches under [voice.brain.search].",
        )


def check_settings(report: Report, make: bool):
    """The settings, loaded as the server loads them; None if they will not load."""
    local = PROJECT / "config.local.toml"
    if not local.is_file():
        if make:
            shutil.copy(PROJECT / "config.local.example.toml", local)
            report.ok("made config.local.toml, your own settings, from the example")
        else:
            report.note(
                "there is no config.local.toml, where your own settings go",
                "Run `./clank setup` to make one.",
            )
    try:
        from desk_display.config import load_settings

        settings = load_settings(PROJECT / "config.toml")
    except Exception as error:  # noqa: BLE001 - whatever is wrong with the file, say it
        report.fix(
            f"the settings do not load: {str(error)[:200]}",
            "Mend config.toml or config.local.toml where it says, then try again.",
        )
        return None
    report.ok("the settings load")
    variables = getattr(settings, "variables", {}) or {}
    if not variables.get("latitude"):
        report.note(
            "no location is set, so the weather stays empty",
            "Set latitude and longitude under [variables] in config.local.toml.",
        )
    others = [c for c in settings.allowed_clients if c not in ("127.0.0.1", "::1", "localhost")]
    if not settings.allowed_clients:
        report.note(
            "no devices are listed, so anything that can reach the server may open the display",
            "That is only this computer until Tailscale serves it. Before then, list your",
            "devices under allowed_clients: 'Putting it on a tablet' in README.md.",
        )
    elif not others:
        report.note(
            "only this computer may open the display",
            "For a tablet or phone, see 'Putting it on a tablet' in README.md.",
        )
    return settings


def check_hearing(report: Report, settings, fetch: bool) -> None:
    if not settings.wake.model.is_file():
        report.fix(
            f"the wake phrase model is missing: {settings.wake.model.name}",
            "It comes with the project: `git checkout models/` brings it back.",
        )
    folder = settings.wake.model_dir
    for name, (url, size) in HEARING_MODELS.items():
        path = folder / name
        if path.is_file() and path.stat().st_size == size:
            continue
        if not fetch:
            report.fix(
                f"a hearing model is missing: {name}",
                "Run `./clank setup`, which fetches it (about 3 MB for all three).",
            )
            continue
        folder.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        try:
            with urllib.request.urlopen(url, timeout=DOWNLOAD_SECONDS) as reply:
                data = reply.read(size + 1)
            if len(data) != size:
                raise OSError("it was not the size expected")
            part.write_bytes(data)
            part.replace(path)
            report.ok(f"fetched {name}")
        except OSError as error:
            part.unlink(missing_ok=True)
            report.fix(f"could not fetch {name}: {error}", f"Save {url}", f"as {path}")
    if all((folder / name).is_file() for name in HEARING_MODELS) and settings.wake.model.is_file():
        report.ok("the models that hear 'Hey Clank'")


def check_speech_to_text(report: Report, settings, running: bool) -> None:
    url = urlsplit(settings.voice.stt_url)
    host, port = url.hostname or "127.0.0.1", url.port or (443 if url.scheme == "https" else 80)
    if answers(host, port):
        report.ok(f"speech-to-text, answering at {host}:{port}")
        return
    vllm = Path(os.environ.get("VLLM_HOME", Path.home() / "vllm")) / "bin" / "vllm"
    local = host in ("127.0.0.1", "localhost") and port == 8011
    if local and vllm.is_file():
        if running:
            report.fix(
                "speech-to-text (Whisper) is not running",
                "Run `./clank start`. It takes half a minute to load.",
            )
        else:
            report.ok("speech-to-text (Whisper on vLLM) is installed; `./clank start` starts it")
    else:
        report.fix(
            f"there is no speech-to-text server at {host}:{port}",
            "Clank needs one that speaks the OpenAI transcription API. 'Speech-to-text'",
            "in README.md says how to set one up, or how to point Clank at one you have",
            "([voice.stt] in config.local.toml).",
        )


def check_extras(report: Report, settings) -> None:
    command = settings.screen.command[0] if settings.screen.command else ""
    if command and (shutil.which(command) or Path(command).is_file()):
        report.ok("a browser to draw dashboards with, so Clank can see his own work")
    else:
        report.note(
            "no browser was found to draw dashboards with, so Clank builds without seeing",
            "Install Chrome or Chromium. If it is not on the PATH (it is not on macOS),",
            "set its full path under [screen] in config.local.toml: the example shows how.",
        )
    if find("tailscale"):
        try:
            serving = subprocess.run(
                [find("tailscale"), "serve", "status"],
                capture_output=True, text=True, timeout=10, check=False,
            ).stdout.strip()  # fmt: skip
        except (OSError, subprocess.TimeoutExpired):
            serving = ""
        if serving and "No serve config" not in serving:
            report.ok("Tailscale, serving the display to your other devices")
        else:
            report.note(
                "Tailscale is installed but not serving the display",
                f"Run once: tailscale serve --bg {settings.port}",
            )
    else:
        report.note(
            "Tailscale is not installed, so only this computer can open the display",
            "It is how a tablet reaches Clank safely: 'Putting it on a tablet' in README.md.",
        )
    free = shutil.disk_usage(PROJECT).free / 1e9
    if free < 5:
        report.note(f"only {free:.1f} GB of disk is free", "Clank's models need room; clear some.")


def check_running(report: Report, settings) -> None:
    base = f"http://127.0.0.1:{settings.port}"
    voice = read_json(f"{base}/api/voice")
    if voice is None:
        report.fix("Clank's server is not running", "Run `./clank start`.")
        return
    if voice.get("ready"):
        report.ok("Clank's server is running, and he is ready to talk")
    else:
        waiting = ", ".join(voice.get("waiting") or []) or "his voice"
        report.fix(
            f"Clank's server is running, but he is not ready: waiting for {waiting}",
            "Give it a minute after a start. If it stays, `./clank logs` shows why.",
        )
    state = read_json(f"{base}/api/dashboards") or {}
    if state.get("restart_needed"):
        report.note(
            "code or settings changed since the server started",
            "Press Restart on a display, or run `./clank restart`, to apply them.",
        )


def main() -> None:
    mode = sys.argv[1] if len(sys.argv) > 1 else "doctor"
    setting_up = mode == "setup"
    print("Setting Clank up." if setting_up else "Checking Clank.")
    report = Report()
    check_programs(report)
    settings = check_settings(report, make=setting_up)
    if settings is not None:
        check_brain(report, settings)
        check_hearing(report, settings, fetch=setting_up)
        check_speech_to_text(report, settings, running=not setting_up)
        check_extras(report, settings)
        if not setting_up:
            check_running(report, settings)
    print()
    if report.failed:
        print(f"{report.failed} thing(s) to fix, marked FIX above. Fix them and run this again.")
        sys.exit(1)
    if setting_up:
        port = settings.port if settings else 8765
        print("Clank is set up. Next:")
        print("  ./clank start             start him")
        print(f"  then open http://127.0.0.1:{port} in a browser on this computer")
        print("  ./clank autostart on      have him start whenever this computer does")
    else:
        print("All is well." if not report.warned else "Clank works. The notes above are optional.")


if __name__ == "__main__":
    main()
