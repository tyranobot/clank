---
name: clank-talk
description: Say something to Clank through the real voice route and see what he heard, what he replied, how long it took and which tools he used. Use to verify any change to Clank's prompt, tools, voice pipeline or wake phrase, and to reproduce something the user says Clank did wrong.
---

# Talking to Clank

`tools/dev/talk.py` speaks your words in a synthetic voice and sends them the way a display would. It exercises speech recognition, Clank himself, his tools and his speech.

```
uv run python tools/dev/talk.py "what's on my calendar tomorrow?"
uv run python tools/dev/talk.py --wake "Hey Clank, what time is it?"
uv run python tools/dev/talk.py --dashboard sports "what am I looking at?"
uv run python tools/dev/talk.py --typed "what's on the home dashboard?"
```

- Without `--wake` it is a tapped request (`/api/voice/turn`).
- With `--wake` the sound is streamed to `/ws/listen` as a microphone sends it, so the wake phrase and the end of the request must both be detected. Start the text with "Hey Clank".
- With `--typed` the words go as text to `/api/voice/text`, as the display's keyboard sends them. No speech is recognised or made, so it is the quickest way to test Clank himself (his prompt, his tools) and the one to use unless the voice is what you are testing.
- `--dashboard` says which dashboard the display is showing; Clank is told, and his screen picture follows it.

## This is the real Clank

He does what he is asked: dashboards change, alarms are set, calendar events are created. So:

- Prefer requests that change nothing ("what alarms are set?", "what's on the home dashboard?").
- When you must test a change, clean up after it: cancel the alarm, ask him to undo, or delete what he made. Say in your report what you left behind.
- Never test calendar changes or deletions on the user's real calendar without asking.
- It shares the user's conversation with Clank. What you say becomes part of it.

## Reading the result

- `heard:` is Whisper's transcript. If it is wrong, the problem is before Clank.
- `tools` lists what he called. This is how to check that he used a tool rather than guessing, read the playbook before building, or looked at his work.
- With `--wake`: no `wake phrase heard` line means the detector missed it (synthetic voices are missed sometimes; try again before concluding anything). `nothing` after a wake means no request followed or the false-wake check dropped it.

## Testing a prompt change

A conversation in progress keeps the prompt it began with. To see a change to `system_prompt` in `config.toml`:

```
tools/dev/services.sh stop server && rm -f .cache/voice-session.json && tools/dev/services.sh start server
```

Then talk. Ask the same thing two or three ways before deciding the prompt works; one good answer proves little.
