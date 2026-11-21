---
name: clank-services
description: Start, stop, restart or check Clank's display server and speech-to-text server. Use whenever a change to Python or config.toml needs applying, when something is not responding, or before and after any work that depends on the server being up.
---

# Clank's services

Two programs must be running: the display server and Whisper (speech-to-text). `tools/dev/services.sh` controls both.

```
tools/dev/services.sh status              # start here
tools/dev/services.sh start               # start whatever is down
tools/dev/services.sh restart server      # apply Python or config changes
tools/dev/services.sh restart whisper     # rarely needed; takes half a minute
tools/dev/services.sh stop
```

## Rules

- **Check before restarting.** Run `uv run python -m desk_display --check` first. It loads the config and builds the app; if it fails, fix that instead of restarting into a server that will not start.
- **Do not restart mid-request.** If the user may be talking to Clank, say so first. A restart cuts him off.
- **Use the script, not a bare `uv run`.** It starts the server detached with a clean environment. A server started straight from this session inherits `CLAUDE*` variables and dies with the session.
- **A restart is not always needed.** Dashboards and files in `client/` apply at once. `[sources]` and `[variables]` apply with `curl -s -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8765/api/sources/reload`. Only Python and the rest of the config need a restart.
- **A changed system prompt needs a new conversation**, not just a restart: stop the server, delete `.cache/voice-session.json`, start it.

## Reading `status`

- `restart needed: YES` means Python or config changed since the server started. The user sees a Restart button on the display.
- `sources failing` names sources whose last fetch failed, and why. A missing `[variables]` value is the usual reason.
- `problems reported by displays` are script errors and refusals sent from the tablet, with file and line.
- `hands-free connections opened lately: 0` means no display has its microphone open to the server.

Logs are `.cache/logs/server.log` and `.cache/logs/whisper.log`. Clank cannot read `.cache/`; a development session can.

After any restart, finish with `tools/dev/services.sh status`. `docs/operations.md` has what has gone wrong before.
