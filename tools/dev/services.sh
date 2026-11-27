#!/bin/sh
# Start, stop or check the two programs Clank needs on this computer: the
# display server and the speech-to-text server (Whisper on vLLM).
#
#   tools/dev/services.sh status
#   tools/dev/services.sh start | stop | restart [server|whisper]
#
# Both are started detached, with a clean environment, so they outlive the
# shell (or the Claude Code session) that started them and so Clank's own
# Claude runs do not inherit another session's variables. Logs go to
# .cache/logs/. VLLM_HOME says where vLLM is installed (default ~/vllm).
set -u
project=$(cd "$(dirname "$0")/../.." && pwd)
vllm=${VLLM_HOME:-$HOME/vllm}
logs="$project/.cache/logs"
port=$(sed -n 's/^port *= *\([0-9]*\).*/\1/p' "$project/config.toml" | head -1)
port=${port:-8765}
what=${2:-all}

up() { curl -sf -o /dev/null -m 3 "$1"; }

start_server() {
    if up "http://127.0.0.1:$port/"; then echo "display server: already running"; return; fi
    mkdir -p "$logs"
    # exec, and every stream pointed away from this script, so that nothing of
    # the script lingers and a caller reading its output is not kept waiting.
    ( cd "$project" && exec nohup env -i HOME="$HOME" USER="${USER:-}" LANG="${LANG:-en_US.UTF-8}" \
        PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" \
        uv run python -m desk_display >> "$logs/server.log" 2>&1 < /dev/null ) &
    for _ in $(seq 1 60); do up "http://127.0.0.1:$port/" && break; sleep 1; done
    up "http://127.0.0.1:$port/" && echo "display server: started" || { echo "display server: FAILED, see $logs/server.log"; tail -5 "$logs/server.log"; }
}

start_whisper() {
    if up "http://127.0.0.1:8011/v1/models"; then echo "whisper: already running"; return; fi
    mkdir -p "$logs"
    ( cd "$HOME" && exec nohup env VLLM_CPU_KVCACHE_SPACE=2 "$vllm/bin/vllm" serve openai/whisper-large-v3-turbo \
        --host 127.0.0.1 --port 8011 --dtype float32 >> "$logs/whisper.log" 2>&1 < /dev/null ) &
    echo "whisper: starting (it takes about half a minute to load)"
    for _ in $(seq 1 90); do up "http://127.0.0.1:8011/v1/models" && break; sleep 2; done
    up "http://127.0.0.1:8011/v1/models" && echo "whisper: started" || { echo "whisper: FAILED, see $logs/whisper.log"; tail -5 "$logs/whisper.log"; }
}

stop_server() { pkill -f "python -m desk_display" && echo "display server: stopped" || echo "display server: was not running"; sleep 2; }
stop_whisper() { pkill -f "vllm serve" && echo "whisper: stopped" || echo "whisper: was not running"; sleep 2; }

status() {
    up "http://127.0.0.1:$port/" && echo "display server: up on port $port" || echo "display server: DOWN"
    up "http://127.0.0.1:8011/v1/models" && echo "whisper: up on port 8011" || echo "whisper: DOWN"
    if up "http://127.0.0.1:$port/"; then
        curl -s "http://127.0.0.1:$port/api/dashboards" | python3 -c "
import json, sys
d = json.load(sys.stdin)
print('restart needed:', 'YES (code or config changed since it started)' if d['restart_needed'] else 'no')
print('dashboards:', ', '.join(x['name'] for x in d['dashboards']))"
        python3 -c "
import json
d = json.load(open('$project/server-status.json'))
print('sources failing:', d.get('sources_failing') or 'none')
print('problems reported by displays:', len(d.get('client_problems', [])))
for p in d.get('client_problems', [])[-3:]: print('  ', p['at'], p['client'], p['problem'][:120])" 2>/dev/null
        tail -400 "$logs/server.log" 2>/dev/null | grep -c "ws/listen\" \[accepted\]" | sed 's/^/hands-free connections opened lately: /'
    fi
    echo "disk used by .cache: $(du -sh "$project/.cache" 2>/dev/null | cut -f1) (see docs/storage.md)"
    curl -s -m 5 "http://127.0.0.1:${port:-8765}/api/storage" 2>/dev/null | python3 -c "
import json, sys
d = json.load(sys.stdin)
print(f\"  Clank's own files: {d['own_mb']} MB of {d['own_budget_mb']} MB\" + (' (OVER)' if d['over_budget'] else ''))
print(f\"  snapshots {d['snapshots_mb']} of {d['snapshots_limit_mb']} MB, history {d['history_mb']} of {d['history_limit_mb']} MB\" + (', history PAUSED: the disk is nearly full' if d['history_paused'] else ''))
print(f\"  voice models: {d['models_mb']} MB; disk free: {d['disk_free_gb']} GB\")
for name, size in sorted(d['other'].items(), key=lambda one: -one[1]):
    if size >= 1: print(f\"  not Clank's, left in .cache by a person or a session: {name}, {size} MB\")" 2>/dev/null
    serve=$(tailscale serve status 2>/dev/null | head -1)
    echo "tailscale serve: ${serve:-not serving}"
}

case "${1:-status}" in
    status) status ;;
    start) [ "$what" != whisper ] && start_server; [ "$what" != server ] && start_whisper ;;
    stop) [ "$what" != whisper ] && stop_server; [ "$what" != server ] && stop_whisper ;;
    restart)
        [ "$what" != whisper ] && { stop_server; start_server; }
        [ "$what" != server ] && [ "$what" != all ] && { stop_whisper; start_whisper; }
        [ "$what" = all ] && start_whisper ;;
    *) echo "usage: $0 status | start | stop | restart [server|whisper]"; exit 2 ;;
esac
