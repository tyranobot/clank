"""Hands-free listening: hearing the wake phrase, then where a request ends.

A display that is listening sends its microphone to the server as 16 kHz
16-bit mono sound. Each connection gets an Ear. An Ear waits for the wake
phrase ("Hey Clank"), then keeps the sound that follows until the person stops
talking, and hands that back as a recording for an ordinary voice turn.

  waiting    spots the wake phrase; nothing is kept but the last moments
  capturing  keeps everything until speech is followed by quiet
  deaf       ignores the microphone (Clank is working or talking)

The phrase is recognised the way openWakeWord does it. Two general models
(melspectrogram.onnx and embedding_model.onnx, from the openWakeWord project)
turn the last two seconds of sound into features, and a small model trained
for the one phrase (models/hey-clank.onnx) scores them, about ten times a
second. That small model was trained on this project's own material: the
phrase in some 900 synthetic voices, mixed with television, speech, household
sounds and echo, against sound-alike phrases and 500 hours of everyday audio.
tools/wake-training/ holds the scripts. A different phrase needs a model
trained for it.

silero_vad.onnx (from the sherpa-onnx project) tells speech from quiet, to
find where a request ends. Everything runs on any OS and loads on first use,
so the server starts quickly.
"""

import collections
import io
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy

SAMPLE_RATE = 16000
MEL_MODEL = "melspectrogram.onnx"
EMBEDDING_MODEL = "embedding_model.onnx"
VAD_MODEL = "silero_vad.onnx"
# The phrase model looks at this much sound at a time, as it was trained to.
SPOT_WINDOW = 2 * SAMPLE_RATE
# A new look is taken each time this much more sound has arrived.
SPOT_EVERY = 1280
# This many looks in a row must agree before the phrase counts as heard.
SPOT_AGREE = 2
# A look this sure, but short of the threshold, is worth a line in the log:
# it shows how close real attempts come, which is what the threshold is
# tuned by.
NEAR_MISS = 0.1
MEL_WINDOW, MEL_STEP = 76, 8
# The person talking to Clank is nearer the microphone than a television is.
# Sound at least this fraction as loud as their voice counts as them talking;
# anything quieter is the room.
NEAR_FRACTION = 0.3
NEAR_FLOOR = 150
# How much sound from before the wake phrase was recognised goes into the
# recording. Recognition lags the words a little, so a request spoken straight
# after the phrase has already begun; this keeps its start.
LEAD_IN_SECONDS = 2.0
VAD_WINDOW = 512


@dataclass(frozen=True)
class WakeSettings:
    enabled: bool
    # What is said to get Clank's attention, as shown to people.
    phrase: str
    # The model trained to hear that phrase.
    model: Path
    # Where the general models are kept.
    model_dir: Path
    # 0 to 1. Lower hears the phrase more readily and mistakes more for it.
    threshold: float
    # Quiet this long after speech ends the request.
    silence_seconds: float
    # Given up on if nothing is said this long after the wake phrase.
    no_speech_seconds: float
    max_request_seconds: float
    # For finding out why the phrase is not heard: the server logs how loud
    # each display's microphone is, and keeps its last half minute of sound in
    # memory, which /api/wake/recent saves to the cache folder. Leave off.
    debug: bool = False


class WakeModels:
    """The models every Ear shares."""

    def __init__(self, settings: WakeSettings) -> None:
        self.settings = settings
        self.phrase_model = None

    def load(self) -> None:
        if self.phrase_model is not None:
            return
        # Imported here: neither is needed unless hands-free listening is on.
        import onnxruntime
        import sherpa_onnx

        def session(path: Path):
            options = onnxruntime.SessionOptions()
            options.intra_op_num_threads = 1
            options.inter_op_num_threads = 1
            return onnxruntime.InferenceSession(
                str(path), options, providers=["CPUExecutionProvider"]
            )

        folder = self.settings.model_dir
        self.mel_model = session(folder / MEL_MODEL)
        self.embedding_model = session(folder / EMBEDDING_MODEL)
        self.sherpa = sherpa_onnx
        self.phrase_model = session(self.settings.model)

    def score(self, window: numpy.ndarray) -> float:
        """How sure the phrase model is that `window` (two seconds of 16-bit
        sound) ends with the wake phrase, 0 to 1."""
        sound = window.astype(numpy.float32)[None, :]
        mel = self.mel_model.run(None, {self.mel_model.get_inputs()[0].name: sound})[0]
        mel = numpy.squeeze(mel) / 10 + 2
        pieces = [
            mel[start : start + MEL_WINDOW]
            for start in range(0, mel.shape[0] - MEL_WINDOW + 1, MEL_STEP)
        ]
        batch = numpy.stack(pieces)[..., None].astype(numpy.float32)
        embedding = self.embedding_model.run(
            None, {self.embedding_model.get_inputs()[0].name: batch}
        )[0].reshape(len(pieces), -1)
        features = embedding[-16:][None, :, :].astype(numpy.float32)
        score = self.phrase_model.run(None, {self.phrase_model.get_inputs()[0].name: features})
        return float(numpy.squeeze(score[0]))

    def new_vad(self):
        config = self.sherpa.VadModelConfig()
        config.silero_vad.model = str(self.settings.model_dir / VAD_MODEL)
        config.silero_vad.min_silence_duration = self.settings.silence_seconds
        config.silero_vad.min_speech_duration = 0.2
        config.sample_rate = SAMPLE_RATE
        return self.sherpa.VoiceActivityDetector(
            config, buffer_size_in_seconds=self.settings.max_request_seconds + 10
        )


def loudness(samples: numpy.ndarray) -> float:
    """Root mean square of 16-bit samples."""
    if not len(samples):
        return 0.0
    return float(numpy.sqrt(numpy.mean(samples.astype(numpy.float32) ** 2)))


def to_wav(samples: numpy.ndarray) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(SAMPLE_RATE)
        wav_file.writeframes(samples.astype(numpy.int16).tobytes())
    return buffer.getvalue()


class Ear:
    """One display's microphone. Feed it sound; it says what happened."""

    def __init__(self, models: WakeModels) -> None:
        models.load()
        self.models = models
        self.settings = models.settings
        self.state = "waiting"
        # The last two seconds heard while waiting, and how much of it is new
        # since the phrase model last looked.
        self.window = numpy.zeros(0, dtype=numpy.int16)
        self.unlooked = 0
        self.agreed = 0
        # The surest the phrase model has been without waking, since the
        # server last noted it.
        self.nearly = 0.0
        self.run_best = 0.0
        self.vad = models.new_vad()
        self.lead_in: collections.deque[numpy.ndarray] = collections.deque()
        self.lead_in_samples = 0
        self.kept: list[numpy.ndarray] = []
        self.kept_samples = 0
        # Sound not yet given to the speech detector, which takes fixed windows.
        self.unjudged = numpy.zeros(0, dtype=numpy.float32)
        self.voice_level = 0.0
        self.near_samples = 0
        self.far_samples = 0
        self.vad_heard_speech = False
        self.woken = False

    def wait(self) -> None:
        """Go back to waiting for the wake phrase."""
        self.state = "waiting"
        self.window = numpy.zeros(0, dtype=numpy.int16)
        self.unlooked = 0
        self.agreed = 0
        self.lead_in.clear()
        self.lead_in_samples = 0

    def deafen(self) -> None:
        self.state = "deaf"

    def capture(self, with_lead_in: bool = False) -> None:
        """Start keeping a request, as if the wake phrase had just been heard."""
        self.state = "capturing"
        # Whether this request began with the wake phrase (and so includes it).
        self.woken = with_lead_in
        self.kept = list(self.lead_in) if with_lead_in else []
        self.kept_samples = sum(len(part) for part in self.kept)
        self.heard_at = self.kept_samples
        self.vad.reset()
        self.unjudged = numpy.zeros(0, dtype=numpy.float32)
        # How loud the speaker is: known from the wake phrase, or learned as
        # a tapped request goes on.
        self.voice_level = max((loudness(part) for part in self.kept), default=0.0)
        self.near_samples = 0
        self.far_samples = 0
        self.vad_heard_speech = False

    def recording(self) -> bytes:
        return to_wav(numpy.concatenate(self.kept)) if self.kept else b""

    def feed(self, sound: bytes) -> str | None:
        """Take in the next piece of microphone sound (16-bit samples).

        Returns "wake" when the wake phrase is heard, "request" when a request
        has ended and `recording()` holds it, "nothing" when the wait for a
        request ran out, and None otherwise.
        """
        if self.state == "deaf" or len(sound) < 2:
            return None
        samples = numpy.frombuffer(sound[: len(sound) // 2 * 2], dtype=numpy.int16)
        if self.state == "waiting":
            self.lead_in.append(samples)
            self.lead_in_samples += len(samples)
            while self.lead_in_samples - len(self.lead_in[0]) > LEAD_IN_SECONDS * SAMPLE_RATE:
                self.lead_in_samples -= len(self.lead_in.popleft())
            self.window = numpy.concatenate([self.window, samples])[-SPOT_WINDOW:]
            self.unlooked += len(samples)
            if len(self.window) < SPOT_WINDOW or self.unlooked < SPOT_EVERY:
                return None
            self.unlooked = 0
            score = self.models.score(self.window)
            sure = score > self.settings.threshold
            if sure:
                self.run_best = max(self.run_best, score)
            else:
                # The best of this look, and of a run of sure looks that has
                # just ended too short to wake.
                best = max(score, self.run_best)
                self.run_best = 0.0
                if best >= NEAR_MISS:
                    self.nearly = max(self.nearly, best)
            self.agreed = self.agreed + 1 if sure else 0
            if self.agreed >= SPOT_AGREE:
                self.run_best = 0.0
                self.capture(with_lead_in=True)
                return "wake"
            return None
        return self.keep(samples)

    def keep(self, samples: numpy.ndarray) -> str | None:
        self.kept.append(samples)
        self.kept_samples += len(samples)
        level = loudness(samples)
        if not self.woken:
            self.voice_level = max(self.voice_level, level)
        if level >= max(NEAR_FRACTION * self.voice_level, NEAR_FLOOR):
            self.near_samples += len(samples)
            self.far_samples = 0
        else:
            self.far_samples += len(samples)
        self.unjudged = numpy.concatenate([self.unjudged, samples.astype(numpy.float32) / 32768])
        talking = False
        while len(self.unjudged) >= VAD_WINDOW:
            self.vad.accept_waveform(self.unjudged[:VAD_WINDOW])
            self.unjudged = self.unjudged[VAD_WINDOW:]
            talking = self.vad.is_speech_detected()
            self.vad_heard_speech = self.vad_heard_speech or talking
        since_wake = (self.kept_samples - self.heard_at) / SAMPLE_RATE
        # A request is the speaker talking and then stopping. They have
        # stopped when the room goes quiet, or when only quieter sound is
        # left, such as a television that never pauses.
        spoke = self.near_samples >= 0.3 * SAMPLE_RATE
        gone_quiet = self.vad_heard_speech and not talking
        stopped = self.far_samples >= self.settings.silence_seconds * SAMPLE_RATE or gone_quiet
        if spoke and stopped:
            return "request"
        if since_wake >= self.settings.max_request_seconds:
            return "request" if spoke else "nothing"
        if not spoke and since_wake >= self.settings.no_speech_seconds:
            return "nothing"
        return None
