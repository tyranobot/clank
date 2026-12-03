---
name: clank-wake
description: Diagnose and tune Clank's wake phrase and hands-free listening. Use when the user says "Hey Clank" is not heard, wakes when it should not, cuts requests short or never stops listening.
---

# Diagnosing "Hey Clank"

Work down this list. Each step rules out a layer; do not skip to tuning.

## 1. Is the display's microphone reaching the server?

```
tools/dev/services.sh status
grep -E 'ws/listen|wake phrase|woke, but|reports:' .cache/logs/server.log | tail -20
```

- No recent `/ws/listen` connection from the tablet's address: the page has not opened its microphone. First see whether his hearing was turned off there: the microphone button in the dock, crossed out while it is off. Look for `hands-free listening could not start` among the problems reported. On screen, the talk button shows a steady ring when listening is on.
- `nearly woke, as sure as 0.34 of the 0.30 needed` lines show how sure the model was when it did not wake (one look over the threshold is not enough; two in a row are). Real attempts that score just under the threshold say to lower it; attempts that score near zero say the model does not know the voice, and only retraining helps.
- `wake phrase heard` lines mean detection works and the trouble is later.
- `wake was strong (peak 0.99, 10 sure looks)` or `wake was weak (...)` says how sure the model was of a wake once the request ended. A strong wake stands whatever the words were; a weak one needs words that sound like the phrase (`WAKE_SOUNDS` in `desk_display/server.py`). Real attempts are nearly always strong, so a run of weak ones points at the room or the microphone.
- `heard something, but not a request to him` means a wake or a follow-up went no further: the words did not sound like the phrase, there were none, or Clank judged they were not meant for him and replied `(not for me)`.
- `wake phrase heard, stopping him` means the phrase was said while he was working or talking and was sure enough to stop him.

## 2. Does the path work at all?

```
uv run python tools/dev/talk.py --wake "Hey Clank, what time is it?"
```

This bypasses the tablet. If it works, the server side is sound and the problem is the room, the voice or the tablet.

## 3. What is the tablet actually sending?

Set `debug = true` under `[voice.wake]` in `config.toml`, restart the server, and wait for the tablet to reconnect.

- The log then shows each display's level every ten seconds: `peak N of 32767`. Near zero means silence is arriving.
- `curl -s http://127.0.0.1:8765/api/wake/recent` saves the last half minute each display sent to `.cache/logs/wake-<address>.wav`. Transcribe it to hear what is in the room: `curl -s http://127.0.0.1:8011/v1/audio/transcriptions -F file=@<that file> -F model=openai/whisper-large-v3-turbo -F language=en`.
- Ask the user to say the phrase several times, then save and examine. **Judge by their real voice in their real room.** Synthetic tests were badly optimistic here once.

These recordings are the user's room. Delete them when done, and set `debug` back to `false`.

## 4. Tune

All under `[voice.wake]`:

- `threshold` (0 to 1, 0.4 here; the model was trained for 0.5): lower hears the phrase more readily and false-wakes more. A false wake the model was not sure of makes no sound and usually goes no further.
- `follow_up_seconds`: how long after a reply someone can go on without the phrase; 0 turns that off.
- `silence_seconds`: how long the speaker must be quiet for a request to end.
- `no_speech_seconds`: how long to wait for a request after the phrase.

In `desk_display/wake.py`: `SPOT_AGREE` (how many looks in a row must agree; 1 gave six false wakes in 16 minutes of television, 2 gave none) and `NEAR_FRACTION` (how loud, relative to the speaker, counts as them still talking).

Measure before and after on saved recordings, not by feel: feed a WAV through `Ear` from `desk_display/wake.py` and count the `wake` events.

## 5. Retrain

If the model simply does not hear someone, retrain with recordings of them: `tools/wake-training/README.md`. Twenty repetitions of the phrase from the real speaker, in the real room, help more than any amount of synthetic data. The training needs several GB of downloads; say so before starting.

## What is normal

Of the user's own recorded attempts the model hears all but one or two in forty-odd (it was trained on them, so expect a little worse), and about one false wake an hour on general audio, nearly all of them silent and dropped. Speech from a television louder than the speaker will keep a request open. Clank can be woken while he is working or talking, which stops him, except through a sentence of his own that could itself be taken for the phrase; over his own voice the phrase may need saying twice.
