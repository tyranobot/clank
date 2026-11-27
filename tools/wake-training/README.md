# Training the wake phrase model

These are the scripts that made `models/hey-clank.onnx`, kept as they were run. They are a record of the method more than a finished tool: paths point at the folder they were run in and need changing before another run.

1. `1_generate_clips.py` says the phrase, and phrases that sound like it, in about 900 synthetic voices (the Piper voice `en_US-libritts_r-medium`) at varied speeds. 7,200 clips of each.
2. `2_make_features.py` places each clip at the end of a two-second window over a background (recordings of the room with its television on, LibriSpeech speech, ESC-50 household sounds, hiss), at 3 dB below to 25 dB above the background, half of them with echo, and turns every window into openWakeWord features. A tenth of the voices are held out for testing.
3. `3_train.py` trains a small network to tell the phrase from everything else. The "everything else" is the sound-alike clips, the backgrounds, and openWakeWord's published feature sets: the first 500 hours of `openwakeword_features_ACAV100M_2000_hrs_16bit.npy` and most of `validation_set_features.npy`, with the rest held out to count false wakes. Every few rounds it gathers the examples it is most wrong about and shows them more often.

What mattered:

- **Enough everyday audio.** Trained without the 500 hours, the model false-woke about 150 times an hour. With them, about 1.5.
- **Background from the real room.** A general keyword spotter that worked on clean synthetic voices heard none of six real attempts over a television.
- **Real recordings to judge by.** The scores that decided the threshold came from the user saying the phrase in their own room, not from synthetic tests, which were optimistic.

- **The real speaker.** The first model heard 96% of clean synthetic voices and about half of the user's own attempts. Twenty-two recordings of the user, each placed 400 times over backgrounds and making up a quarter of the positives in every batch, took that to 9 of 10 over a television.

The recordings are cut from what the tablet's microphone sends (`debug` under `[voice.wake]`, then `/api/wake/recent`), kept under `.cache/`, and deleted once the model is built. `3_train.py` takes the hidden size, the dropout and how many of each batch's 256 positives are real (`128 0.3 64` made the present model), and writes the `.onnx` file.

To train for a different phrase or other voices, change the phrase lists in step 1 and add recordings of the real speakers as extra positive clips in step 2.
