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
# After waking, the phrase model goes on looking for about a second, while
# the phrase is still inside its two seconds, to learn how sure it was. A real
# "Hey Clank" is unmistakable to it: of 43 heard in the user's own room, 41
# peaked at 0.9 or more or had three looks above 0.7, where the television
# alone never reached 0.3. A wake that sure needs no second opinion.
CONFIRM_LOOKS = 10
STRONG_PEAK = 0.9
STRONG_LOOK = 0.7
STRONG_LOOKS = 3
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
# A request still open after this long is probably being held open by other
# speech (a television about as loud as the speaker never falls to a third of
# their loudest moment). From then on the bar is higher: sound must be at
# least LATE_FRACTION as loud, over the last half second, as the speaker
# typically was, to count as them still talking.
LATE_SECONDS = 6.0
LATE_FRACTION = 0.5
LATE_SMOOTH = 5
# How much sound from before the wake phrase was recognised goes into the
# recording. Recognition lags the words a little, so a request spoken straight
# after the phrase has already begun; this keeps its start.
LEAD_IN_SECONDS = 2.0
VAD_WINDOW = 512
# After a tap, this long passes before any sound is taken for the speaker.
SETTLE_SECONDS = 0.5
# This much speech as loud as the last speaker's, in the wait after a reply,
# is taken as them going on.
FOLLOW_SPEECH_SECONDS = 0.2
# A pause this long in a request is worth telling the server of: it has the
# words so far written down then, so they are ready sooner if this was the end.
PAUSE_SECONDS = 0.5
# After a request has seemed to end, this much more speech as loud as the
# speaker's means they had only stopped to think, and the request goes on.
RESUME_SPEECH_SECONDS = 0.3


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
    # After a reply, speech this soon is taken as possibly a follow-up, with
    # no wake phrase; Clank judges whether it was meant for him. 0 for never.
    follow_up_seconds: float = 0.0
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


# How long after the phrase the sound is read for a word or two said on its
# heels, "stop" above all, instead of waiting out the whole time for a request.
GLANCE_SECONDS = 1.6


class Ear:
    """One display's microphone. Feed it sound; it says what happened."""

    def __init__(self, models: WakeModels) -> None:
        models.load()
        self.models = models
        self.settings = models.settings
        self.state = "waiting"
        # The last two seconds heard while waiting, and how much of it is new
        # since the phrase model last looked.
        self.window = numpy.zeros(SPOT_WINDOW, dtype=numpy.int16)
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
        # How sure the phrase model was of the wake that began this request.
        self.wake_peak = 0.0
        self.wake_sure_looks = 0
        self.confirming = 0
        # Whether how loud the speaker is was known when the request began
        # (from the wake phrase, or from their last request), or is being
        # learned as it goes on (after a tap).
        self.level_known = False
        # How loud the last speaker was, and the wait for them to go on with
        # no wake phrase: samples of it left, and how much of them was speech
        # as loud as theirs.
        self.last_voice_level = 0.0
        self.follow_left = 0
        self.follow_near = 0
        self.follow_vad = models.new_vad()
        self.followed = False
        # How loud the last few pieces were, and the speaker's usual
        # loudness so far (see LATE_SECONDS).
        self.recent_levels: collections.deque[float] = collections.deque(maxlen=LATE_SMOOTH)
        self.typical_sum = 0.0
        self.typical_count = 0
        # Whether the pause going on has been told of, and how much speech
        # there has been since a request seemed to end (see `linger`).
        self.pause_told = False
        self.resumed_samples = 0
        # Whether it has been said that nothing has followed the phrase yet.
        self.glanced = False

    @property
    def wake_strong(self) -> bool:
        """Whether the wake that began this request was beyond doubt."""
        return self.wake_peak >= STRONG_PEAK or self.wake_sure_looks >= STRONG_LOOKS

    def wait(self) -> None:
        """Go back to waiting for the wake phrase."""
        self.state = "waiting"
        # Two seconds of silence, not nothing: the phrase model looks at two
        # seconds at a time, and made to wait until that much new sound had
        # arrived it heard none of the phrases said in the first second after
        # Clank finished, which is just when people say it again.
        self.window = numpy.zeros(SPOT_WINDOW, dtype=numpy.int16)
        self.unlooked = 0
        self.agreed = 0
        self.lead_in.clear()
        self.lead_in_samples = 0

    def deafen(self) -> None:
        self.state = "deaf"
        self.follow_left = 0

    def follow(self, seconds: float) -> None:
        """Clank has just answered: for this long, speech as loud as the last
        speaker's is kept as a request of its own, with no wake phrase. Whether
        it was meant for him is for him to judge."""
        if self.state != "waiting" or seconds <= 0 or self.last_voice_level <= 0:
            return
        self.follow_left = int(seconds * SAMPLE_RATE)
        self.follow_near = 0
        self.follow_vad.reset()

    def relearn_level(self) -> None:
        """Forget how loud the speaker was taken to be and learn it afresh
        from here: the wake phrase was said over other sound (Clank's own
        speaker), so its loudness says nothing about the person's."""
        self.level_known = False
        self.voice_level = 0.0
        self.near_samples = 0
        self.far_samples = 0
        self.heard_at = self.kept_samples

    def capture(self, with_lead_in: bool = False) -> None:
        """Start keeping a request, as if the wake phrase had just been heard."""
        self.state = "capturing"
        # Whether this request began with the wake phrase (and so includes it).
        self.woken = with_lead_in
        self.glanced = False
        self.level_known = with_lead_in
        self.followed = False
        self.follow_left = 0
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
        self.wake_peak = 0.0
        self.wake_sure_looks = 0
        self.confirming = 0
        self.recent_levels.clear()
        self.typical_sum = 0.0
        self.typical_count = 0
        self.pause_told = False
        self.resumed_samples = 0

    def linger(self) -> None:
        """The request seems to have ended, but what was said is still being
        written down: go on keeping the sound, in case the speaker had only
        stopped to think. `feed` then says "more" if they go on."""
        self.state = "lingering"
        self.resumed_samples = 0

    def recording(self) -> bytes:
        return to_wav(numpy.concatenate(self.kept)) if self.kept else b""

    def feed(self, sound: bytes) -> str | None:
        """Take in the next piece of microphone sound (16-bit samples).

        Returns "wake" when the wake phrase is heard, "request" when a request
        has ended and `recording()` holds it, "nothing" when the wait for a
        request ran out, "pause" when the speaker has paused in a request
        that may or may not be over, "glance" when nothing it counts as speech
        has followed the phrase for a moment (though a word or two on its
        heels may have, too short to count), "more" when they have gone on with one
        that had seemed to be (see `linger`), and None otherwise.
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
                # Too soon for the phrase model to look, but not too soon for
                # the last speaker to have gone on.
                return self.listen_on(samples) if self.follow_left > 0 else None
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
                peak = max(self.run_best, score)
                self.run_best = 0.0
                self.capture(with_lead_in=True)
                self.wake_peak = peak
                self.wake_sure_looks = self.agreed if peak > STRONG_LOOK else 0
                self.confirming = CONFIRM_LOOKS
                return "wake"
            if self.follow_left > 0:
                return self.listen_on(samples)
            return None
        if self.confirming:
            self.confirm(samples)
        if self.state == "lingering":
            return self.keep_lingering(samples)
        return self.keep(samples)

    def listen_on(self, samples: numpy.ndarray) -> str | None:
        """While a follow-up is waited for: has the last speaker gone on?"""
        self.follow_left -= len(samples)
        sound = samples.astype(numpy.float32) / 32768
        talking = False
        for start in range(0, len(sound) - VAD_WINDOW + 1, VAD_WINDOW):
            self.follow_vad.accept_waveform(sound[start : start + VAD_WINDOW])
            talking = self.follow_vad.is_speech_detected()
        near = max(NEAR_FRACTION * self.last_voice_level, NEAR_FLOOR)
        if talking and loudness(samples) >= near:
            self.follow_near += len(samples)
        if self.follow_near < FOLLOW_SPEECH_SECONDS * SAMPLE_RATE:
            return None
        level, heard = self.last_voice_level, self.follow_near
        self.capture(with_lead_in=True)
        self.woken = False
        self.followed = True
        self.voice_level = level
        self.near_samples = heard
        return "follow"

    def confirm(self, samples: numpy.ndarray) -> None:
        """One more look at the phrase, now that the request is being kept."""
        self.window = numpy.concatenate([self.window, samples])[-SPOT_WINDOW:]
        self.unlooked += len(samples)
        if self.unlooked < SPOT_EVERY:
            return
        self.unlooked = 0
        self.confirming -= 1
        score = self.models.score(self.window)
        self.wake_peak = max(self.wake_peak, score)
        self.wake_sure_looks += score > STRONG_LOOK

    def take_in(self, samples: numpy.ndarray) -> bool:
        """Add a piece to the request. Whether it sounds like someone talking."""
        self.kept.append(samples)
        self.kept_samples += len(samples)
        self.unjudged = numpy.concatenate([self.unjudged, samples.astype(numpy.float32) / 32768])
        talking = False
        while len(self.unjudged) >= VAD_WINDOW:
            self.vad.accept_waveform(self.unjudged[:VAD_WINDOW])
            self.unjudged = self.unjudged[VAD_WINDOW:]
            talking = self.vad.is_speech_detected()
        return talking

    def keep_lingering(self, samples: numpy.ndarray) -> str | None:
        """Has the speaker gone on with a request that had seemed to end? Only
        speech about as loud as theirs usually was counts, so a television
        behind them does not."""
        talking = self.take_in(samples)
        usual = self.typical_sum / self.typical_count if self.typical_count else self.voice_level
        if talking and loudness(samples) >= max(LATE_FRACTION * usual, NEAR_FLOOR):
            self.resumed_samples += len(samples)
        since_start = (self.kept_samples - self.heard_at) / SAMPLE_RATE
        if (
            self.resumed_samples < RESUME_SPEECH_SECONDS * SAMPLE_RATE
            or since_start >= self.settings.max_request_seconds
        ):
            return None
        self.state = "capturing"
        self.far_samples = 0
        self.near_samples += self.resumed_samples
        self.vad_heard_speech = True
        self.pause_told = False
        return "more"

    def keep(self, samples: numpy.ndarray) -> str | None:
        talking = self.take_in(samples)
        self.vad_heard_speech = self.vad_heard_speech or talking
        # Only sound the speech detector takes for a voice counts as the
        # speaker, and nothing in the first moments after a tap does: the
        # display's own chime, and the tap itself, reach the microphone
        # louder than anybody's voice. Taken for the speaker, they ended the
        # request a second later, before a word had been said.
        # Where how loud the speaker is is already known (from the wake
        # phrase, or their last request) none of this is needed, and it would
        # do harm: a short request said straight after the phrase is over
        # before the speech detector, which starts afresh, has made up its mind.
        level = loudness(samples)
        settled = self.kept_samples - self.heard_at > SETTLE_SECONDS * SAMPLE_RATE
        voiced = self.level_known or (talking and settled)
        if voiced and not self.level_known:
            self.voice_level = max(self.voice_level, level)
        self.recent_levels.append(level)
        since_start = (self.kept_samples - self.heard_at) / SAMPLE_RATE
        if since_start < LATE_SECONDS or not self.typical_count:
            near = level >= max(NEAR_FRACTION * self.voice_level, NEAR_FLOOR)
            if voiced and near:
                # How loud the speaker usually is, for the higher bar later.
                self.typical_sum += level
                self.typical_count += 1
        else:
            lately = float(numpy.sqrt(numpy.mean(numpy.square(self.recent_levels))))
            typical = self.typical_sum / self.typical_count
            near = lately >= max(LATE_FRACTION * typical, NEAR_FLOOR)
        if voiced and near:
            self.near_samples += len(samples)
            self.far_samples = 0
            self.pause_told = False
        else:
            self.far_samples += len(samples)
        since_wake = (self.kept_samples - self.heard_at) / SAMPLE_RATE
        # A request is the speaker talking and then stopping. They have
        # stopped when the room goes quiet, or when only quieter sound is
        # left, such as a television that never pauses.
        spoke = self.near_samples >= 0.3 * SAMPLE_RATE
        gone_quiet = self.vad_heard_speech and not talking
        stopped = self.far_samples >= self.settings.silence_seconds * SAMPLE_RATE or gone_quiet
        if (spoke and stopped) or (spoke and since_wake >= self.settings.max_request_seconds):
            self.last_voice_level = self.voice_level
            return "request"
        if since_wake >= self.settings.max_request_seconds:
            return "nothing"
        if self.woken and not spoke and not self.glanced and since_wake >= GLANCE_SECONDS:
            self.glanced = True
            return "glance"
        if not spoke and since_wake >= self.settings.no_speech_seconds:
            return "nothing"
        if spoke and not self.pause_told and self.far_samples >= PAUSE_SECONDS * SAMPLE_RATE:
            self.pause_told = True
            return "pause"
        return None
