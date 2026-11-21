"""Text to speech. Each engine turns a sentence into a WAV file.

  piper   small and fast; a voice is a file <model_dir>/<voice>.onnx
  kokoro  more natural; <model_dir> holds kokoro-v1.0.onnx and voices-v1.0.bin,
          and a voice is one of its built-in names (am_michael, bm_george, ...)
  pocket  Kyutai's Pocket TTS: the most lifelike of the three and the quickest
          to start speaking. A voice is one of its built-in names (jean,
          marius, alba, ...). It fetches its model and voices itself, into the
          Hugging Face cache, the first time it is used; model_dir is unused.

Models load on first use, so the server starts quickly.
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


SPEAKERS = {"piper": PiperSpeaker, "kokoro": KokoroSpeaker, "pocket": PocketSpeaker}


def create_speaker(engine: str, model_dir: Path, voice: str, speed: float):
    if engine not in SPEAKERS:
        raise ValueError(f"Unknown speech engine in config: {engine}")
    return SPEAKERS[engine](model_dir, voice, speed)
