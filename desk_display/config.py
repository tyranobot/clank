"""Settings loaded from a TOML config file.

A file named <config>.local.toml next to the config (config.local.toml by
default) is merged on top of it. It is git-ignored and is where secrets and
machine-specific paths belong.
"""

import tomllib
from dataclasses import dataclass
from pathlib import Path

from desk_display.brain import Thinker
from desk_display.endpoints import Endpoint, parse_endpoints
from desk_display.screen import ScreenSettings
from desk_display.sources import Source
from desk_display.voice import Mind, VoiceSettings, picked_mind
from desk_display.wake import WakeSettings


@dataclass(frozen=True)
class Settings:
    config_path: Path
    local_config_path: Path
    hosts: list[str]
    port: int
    allowed_clients: list[str]
    cache_dir: Path
    dashboards_dir: Path
    client_dir: Path
    first_dashboard: str
    # The PIN that locks groups of dashboards, and the words that let Clank
    # into them for a conversation (see locks.py). Empty: not set.
    lock_pin: str
    lock_passphrase: tuple[str, ...]
    # How far displays dim after dark, 0 (not at all) to 1 (black).
    night_dim: float
    # The folder of photographs a display shows as its screensaver.
    photos_dir: Path
    # Who a push service may write to about the notifications sent; empty for a stand-in.
    push_contact: str
    user_agent: str
    http_timeout_seconds: float
    variables: dict[str, object]
    # Remote MCP servers known by name: {url, about, headers, tools, by_hand}.
    mcp_servers: dict[str, dict]
    # What Clank may use in his free time: {sources, suggest_for} (own_time.py).
    own_time: dict[str, list[str]]
    sources: dict[str, Source]
    voice: VoiceSettings
    wake: WakeSettings
    screen: ScreenSettings


def read_toml(path: Path) -> dict:
    with path.open("rb") as handle:
        return tomllib.load(handle)


def merge_tables(base: dict, override: dict) -> dict:
    """`base` with `override` laid on top; nested tables merge, other values replace."""
    merged = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge_tables(merged[key], value)
        else:
            merged[key] = value
    return merged


def parse_source(name: str, table: dict) -> Source:
    options = dict(table)
    source_type = options.pop("type", "json")
    return Source(
        name=name,
        type=source_type,
        label=options.pop("label", name.replace("_", " ").capitalize()),
        kind=options.pop("kind", source_type),
        refresh_seconds=options.pop("refresh_seconds"),
        options=options,
    )


# The endpoint name that means Claude Code, which is also what none means.
CLAUDE_CODE = "claude-code"


def parse_thinker(table: dict, endpoints: dict[str, Endpoint], where: str) -> Thinker | None:
    """The model at an endpoint that a table names; None for Claude Code."""
    name = str(table.get("endpoint", "") or CLAUDE_CODE)
    if name == CLAUDE_CODE or not table.get("model"):
        return None
    if name not in endpoints:
        raise ValueError(
            f"{where} names the endpoint '{name}', and there is no [endpoints.{name}]"
            " in config.local.toml"
        )
    return Thinker(endpoints[name], str(table["model"]))


def parse_search(table: dict, servers: dict[str, dict], variables: dict) -> dict | None:
    """The MCP server that searches the web for a model at an endpoint."""
    server = servers.get(table.get("server"))
    if server is None or not table.get("tool"):
        return None
    try:
        headers = {
            name: str(value).format_map(variables) for name, value in server["headers"].items()
        }
    except KeyError as missing:
        raise ValueError(f"Set {missing.args[0]} under [variables]") from None
    return {
        "url": server["url"],
        "headers": headers,
        "tool": table["tool"],
        "argument": table.get("argument", "query"),
        "arguments": dict(table.get("arguments", {})),
    }


def parse_voice(
    table: dict,
    base: Path,
    config_path: Path,
    cache_dir: Path,
    endpoints: dict[str, Endpoint],
    servers: dict[str, dict],
    variables: dict,
    claude_model: str,
) -> VoiceSettings:
    stt = table["stt"]
    brain = table["brain"]
    quick = brain.get("quick", {})
    tts = table["tts"]
    thinker = parse_thinker(brain, endpoints, "[voice.brain]")
    quick_thinker = parse_thinker(quick, endpoints, "[voice.brain.quick]")

    def mind(name: str, model: str, thinker: Thinker | None) -> Mind:
        # The quick model named in config.toml is one of Claude Code's. With a
        # brain at an endpoint it is not used, unless the quick one says where
        # it is as well.
        quick_model = quick.get("model", "") if thinker is None or quick.get("endpoint") else ""
        return Mind(name, model, thinker, quick_model, quick_thinker)

    # What a person may pick from: Claude Code, and each endpoint whose model
    # is known, from its own table or because the brain is set to it.
    named = thinker.endpoint.name if thinker else CLAUDE_CODE
    model = brain["model"] if thinker is None else claude_model
    minds = [mind(CLAUDE_CODE, model, None)] if model else []
    for name, endpoint in endpoints.items():
        model = thinker.model if thinker and name == named else endpoint.model
        if model:
            minds.append(mind(name, model, Thinker(endpoint, model)))
    first = next(one for one in minds if one.name == named)
    return VoiceSettings(
        enabled=table["enabled"],
        stt_url=stt["url"],
        stt_model=stt["model"],
        stt_language=stt["language"],
        brain_model=first.model,
        brain_thinker=first.thinker,
        quick_model=first.quick_model,
        quick_thinker=first.quick_thinker,
        minds=tuple(minds),
        mind=named,
        eyes=parse_thinker(brain.get("eyes", {}), endpoints, "[voice.brain.eyes]"),
        search=parse_search(brain.get("search", {}), servers, variables),
        sessions_dir=cache_dir / "brain",
        reflexes=bool(brain.get("reflexes", True)),
        quick_tools=list(quick.get("tools", [])),
        quick_mcp={name: list(tools) for name, tools in quick.get("mcp", {}).items()},
        brain_tools=brain["tools"],
        brain_denied=brain["denied"],
        brain_workdir=(base / brain["workdir"]).expanduser().resolve(),
        brain_mcp=brain.get("mcp", {}),
        config_path=config_path,
        system_prompt=brain["system_prompt"].strip(),
        idle_reset_seconds=brain["idle_reset_seconds"],
        notes_path=(base / brain["notes_file"]).expanduser().resolve(),
        notes_max_chars=brain["notes_max_chars"],
        tts_engine=tts["engine"],
        tts_model_dir=(base / tts["model_dir"]).expanduser().resolve(),
        tts_voice=tts["voice"],
        tts_speed=tts["speed"],
        tts_pitch=float(tts.get("pitch", 0)),
        tts_robot=float(tts.get("robot", 0)),
        max_recording_bytes=table["max_recording_bytes"],
        # What a person picked on a display goes before what the config says.
    ).thinking_with(picked_mind(cache_dir))


def parse_mcp_servers(tables: dict, listed_by_hand: set[str]) -> dict[str, dict]:
    """The remote MCP servers the config names. Only one a person listed in
    the local file keeps its headers (a token goes only where a person sent
    it) and its list of tools that may change things."""
    servers = {}
    for name, table in tables.items():
        if not isinstance(table, dict) or not isinstance(table.get("url"), str):
            continue
        mine = name in listed_by_hand
        headers = table.get("headers", {}) if mine else {}
        tools = table.get("tools", []) if mine else []
        servers[name] = {
            "url": table["url"],
            "about": str(table.get("about", "")),
            "headers": headers if isinstance(headers, dict) else {},
            "tools": [str(tool) for tool in tools] if isinstance(tools, list) else [],
            "by_hand": mine,
        }
    return servers


def passphrases(given: object) -> tuple[str, ...]:
    """The passphrase in the config, which may be one or a list of several."""
    return tuple(str(one) for one in (given if isinstance(given, list) else [given]) if one)


def load_settings(config_path: Path) -> Settings:
    config_path = config_path.resolve()
    raw = read_toml(config_path)
    local_path = config_path.with_name(f"{config_path.stem}.local.toml")
    by_hand: dict[str, list[str]] = {}
    listed_by_hand: set[str] = set()
    # Where Clank's thinking may be sent, and with which key, is for a person
    # to say: endpoints are read from the local file only, which he can
    # neither read nor write, and one in config.toml counts for nothing.
    endpoints: dict[str, Endpoint] = {}
    # The local file may set the brain to an endpoint, model and all; Claude
    # Code's model is then the one named here.
    own_brain = raw.get("voice", {}).get("brain", {})
    of_claude = own_brain.get("endpoint", CLAUDE_CODE) == CLAUDE_CODE
    claude_model = str(own_brain.get("model", "")) if of_claude else ""
    if local_path.is_file():
        local = read_toml(local_path)
        raw = merge_tables(raw, local)
        endpoints = parse_endpoints(local.get("endpoints", {}))
        my_brain = local.get("voice", {}).get("brain", {})
        chosen = endpoints.get(my_brain.get("endpoint"))
        if chosen and chosen.model and "model" not in my_brain:
            raw["voice"]["brain"]["model"] = chosen.model
        # The MCP servers a person listed themselves, address and all.
        listed_by_hand = {
            name
            for name, table in local.get("mcp_servers", {}).items()
            if isinstance(table, dict) and isinstance(table.get("url"), str)
        }
        for name, table in local.get("sources", {}).items():
            if isinstance(table, dict) and isinstance(table.get("actions"), dict):
                by_hand[name] = sorted(table["actions"])
    # Which of a source's declared actions a person wrote into the local file
    # themselves (see providers/web.py). Worked out here, whatever a file says.
    for name, table in raw.get("sources", {}).items():
        table.pop("actions_by_hand", None)
        if name in by_hand:
            table["actions_by_hand"] = by_hand[name]
    servers = parse_mcp_servers(raw.get("mcp_servers", {}), listed_by_hand)
    # A source that names a server is told where it is and what to send it.
    # Worked out here too, whatever a file says.
    for table in raw.get("sources", {}).values():
        for key in ("server_url", "server_headers", "server_tools", "server_by_hand"):
            table.pop(key, None)
        known = servers.get(table.get("server"))
        if known:
            table.update(
                server_url=known["url"],
                server_headers=known["headers"],
                server_tools=known["tools"],
                server_by_hand=known["by_hand"],
            )
    base = config_path.parent
    server = raw["server"]
    display = raw["display"]
    http = raw["http"]
    return Settings(
        config_path=config_path,
        local_config_path=local_path,
        hosts=server["hosts"],
        port=server["port"],
        allowed_clients=server["allowed_clients"],
        cache_dir=(base / server["cache_dir"]).resolve(),
        dashboards_dir=(base / display["dashboards_dir"]).resolve(),
        client_dir=(base / display["client_dir"]).resolve(),
        first_dashboard=display["first_dashboard"],
        lock_pin=str(raw.get("locks", {}).get("pin", "")),
        lock_passphrase=passphrases(raw.get("locks", {}).get("passphrase", "")),
        night_dim=min(max(float(display.get("night_dim", 0)), 0), 0.9),
        photos_dir=(base / str(display.get("photos_dir", "photos"))).expanduser().resolve(),
        push_contact=str(raw.get("push", {}).get("contact", "")),
        user_agent=http["user_agent"],
        http_timeout_seconds=http["timeout_seconds"],
        variables=raw.get("variables", {}),
        mcp_servers=servers,
        own_time=raw.get("own_time", {}),
        sources={name: parse_source(name, table) for name, table in raw.get("sources", {}).items()},
        voice=parse_voice(
            raw["voice"],
            base,
            config_path,
            cache_dir=(base / server["cache_dir"]).resolve(),
            endpoints=endpoints,
            servers=servers,
            variables=raw.get("variables", {}),
            claude_model=claude_model,
        ),
        wake=WakeSettings(
            enabled=raw["voice"]["enabled"] and raw["voice"]["wake"]["enabled"],
            phrase=raw["voice"]["wake"]["phrase"],
            model=(base / raw["voice"]["wake"]["model"]).expanduser().resolve(),
            model_dir=(base / raw["voice"]["wake"]["model_dir"]).expanduser().resolve(),
            threshold=raw["voice"]["wake"]["threshold"],
            silence_seconds=raw["voice"]["wake"]["silence_seconds"],
            no_speech_seconds=raw["voice"]["wake"]["no_speech_seconds"],
            follow_up_seconds=float(raw["voice"]["wake"].get("follow_up_seconds", 0)),
            max_request_seconds=raw["voice"]["wake"]["max_request_seconds"],
            debug=raw["voice"]["wake"].get("debug", False),
        ),
        screen=ScreenSettings(
            enabled=raw["screen"]["enabled"],
            command=raw["screen"]["command"],
            timeout_seconds=raw["screen"]["timeout_seconds"],
            settle_ms=raw["screen"]["settle_ms"],
        ),
    )
