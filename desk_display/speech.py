"""Text to speech. Each engine turns a sentence into a WAV file.

  piper   small and fast; a voice is a file <model_dir>/<voice>.onnx
  kokoro  more natural; <model_dir> holds kokoro-v1.0.onnx and voices-v1.0.bin,
          and a voice is one of its built-in names (am_michael, bm_george, ...)
  pocket  Kyutai's Pocket TTS: the most lifelike of the three and the quickest
          to start speaking. A voice is one of its built-in names (jean,
          marius, alba, ...). It fetches its model and voices itself, into the
          Hugging Face cache, the first time it is used; model_dir is unused.

Models load on first use, so the server starts quickly.

Whatever the engine, the voice can then be given a character: `pitch` raises
or lowers it (in semitones; it also quickens or slows by the same measure,
as a record played faster does), and `robot`, from 0 to 1, lays a metallic
ring over it, as of a voice from inside a small tin body. Both are plain
arithmetic on the sound, so they work the same everywhere.
"""

import io
import wave
from pathlib import Path

import numpy
from kokoro_onnx import Kokoro
from piper import PiperVoice, SynthesisConfig

KOKORO_MODEL_FILE = "kokoro-v1.0.onnx"
KOKORO_VOICES_FILE = "voices-v1.0.bin"
# Kokoro voice names start with a letter for the accent they were made for.
KOKORO_LANGUAGES = {"a": "en-us", "b": "en-gb"}
INT16_PEAK = 32767


class PiperSpeaker:
    def __init__(self, model_dir: Path, voice: str, speed: float) -> None:
        self.path = model_dir / f"{voice}.onnx"
        # Piper stretches time, so a higher speed is a shorter length scale.
        self.config = SynthesisConfig(length_scale=1 / speed)
        self.voice: PiperVoice | None = None

    def speak(self, text: str) -> bytes:
        if self.voice is None:
            self.voice = PiperVoice.load(self.path)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            self.voice.synthesize_wav(text, wav_file, self.config)
        return buffer.getvalue()


class KokoroSpeaker:
    def __init__(self, model_dir: Path, voice: str, speed: float) -> None:
        self.model_dir = model_dir
        self.voice = voice
        self.speed = speed
        self.language = KOKORO_LANGUAGES.get(voice[:1], "en-us")
        self.model: Kokoro | None = None

    def speak(self, text: str) -> bytes:
        if self.model is None:
            self.model = Kokoro(
                str(self.model_dir / KOKORO_MODEL_FILE), str(self.model_dir / KOKORO_VOICES_FILE)
            )
        samples, rate = self.model.create(
            text, voice=self.voice, speed=self.speed, lang=self.language
        )
        pcm = (numpy.clip(samples, -1, 1) * INT16_PEAK).astype(numpy.int16)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(rate)
            wav_file.writeframes(pcm.tobytes())
        return buffer.getvalue()


class PocketSpeaker:
    def __init__(self, model_dir: Path, voice: str, speed: float) -> None:
        self.voice = voice
        self.model = None
        self.state = None

    def speak(self, text: str) -> bytes:
        if self.model is None:
            # Imported here: it brings PyTorch with it, which the other
            # engines do not need and which is slow to load.
            from pocket_tts import TTSModel

            self.model = TTSModel.load_model()
            self.state = self.model.get_state_for_audio_prompt(self.voice)
        samples = self.model.generate_audio(self.state, text).numpy()
        pcm = (numpy.clip(samples, -1, 1) * INT16_PEAK).astype(numpy.int16)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(self.model.sample_rate)
            wav_file.writeframes(pcm.tobytes())
        return buffer.getvalue()


# The widest change of pitch that still sounds like speech.
MAX_PITCH = 6.0
# The metallic ring: the voice again, a few thousandths of a second late,
# several times over and fainter each time. That short a delay is heard as
# a resonance, not an echo; two of different lengths keep it from humming
# on one note.
RING_DELAYS = (0.0031, 0.0047)
RING_REPEATS = 5


def in_character(wav: bytes, pitch: float, robot: float) -> bytes:
    """A WAV file again, higher or lower by `pitch` semitones and with as
    much of a metallic ring as `robot` (0 to 1) says."""
    pitch = max(-MAX_PITCH, min(MAX_PITCH, pitch))
    robot = max(0.0, min(1.0, robot))
    if not pitch and not robot:
        return wav
    with wave.open(io.BytesIO(wav), "rb") as wav_file:
        rate = wav_file.getframerate()
        channels = wav_file.getnchannels()
        samples = numpy.frombuffer(wav_file.readframes(wav_file.getnframes()), dtype=numpy.int16)
    sound = samples.astype(numpy.float32) / INT16_PEAK
    if channels > 1:
        sound = sound.reshape(-1, channels).mean(axis=1)
    if pitch and len(sound) > 1:
        # Played faster, a sound is higher: read it at a quicker step.
        step = 2 ** (pitch / 12)
        places = numpy.arange(0, len(sound) - 1, step)
        sound = numpy.interp(places, numpy.arange(len(sound)), sound).astype(numpy.float32)
    if robot:
        ring = numpy.zeros_like(sound)
        for seconds in RING_DELAYS:
            delay = max(1, int(seconds * rate))
            for repeat in range(1, RING_REPEATS + 1):
                late = delay * repeat
                if late >= len(sound):
                    break
                ring[late:] += sound[:-late] * (0.7**repeat)
        sound = sound * (1 - 0.35 * robot) + ring * (0.45 * robot)
    # No louder than it came, and never past what the file can hold.
    peak = float(numpy.abs(sound).max()) if len(sound) else 0.0
    before = float(numpy.abs(samples).max()) / INT16_PEAK if len(samples) else 0.0
    if peak > 0:
        sound = sound * (min(before, 1.0) / peak)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(rate)
        wav_file.writeframes((numpy.clip(sound, -1, 1) * INT16_PEAK).astype(numpy.int16).tobytes())
    return buffer.getvalue()


class CharacterSpeaker:
    """Any engine's voice, given a character on its way out."""

    def __init__(self, speaker, pitch: float, robot: float) -> None:
        self.speaker = speaker
        self.pitch = pitch
        self.robot = robot

    def speak(self, text: str) -> bytes:
        return in_character(self.speaker.speak(text), self.pitch, self.robot)


SPEAKERS = {"piper": PiperSpeaker, "kokoro": KokoroSpeaker, "pocket": PocketSpeaker}


def create_speaker(
    engine: str, model_dir: Path, voice: str, speed: float, pitch: float = 0, robot: float = 0
):
    if engine not in SPEAKERS:
        raise ValueError(f"Unknown speech engine in config: {engine}")
    speaker = SPEAKERS[engine](model_dir, voice, speed)
    return CharacterSpeaker(speaker, pitch, robot) if pitch or robot else speaker
