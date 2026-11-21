"""Settings loaded from a TOML config file.

A file named <config>.local.toml next to the config (config.local.toml by
default) is merged on top of it. It is git-ignored and is where secrets and
machine-specific paths belong.
"""

import tomllib
from dataclasses import dataclass
from pathlib import Path

from desk_display.screen import ScreenSettings
from desk_display.sources import Source
from desk_display.voice import VoiceSettings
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
    # How far displays dim after dark, 0 (not at all) to 1 (black).
    night_dim: float
    user_agent: str
    http_timeout_seconds: float
    variables: dict[str, object]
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


def parse_voice(table: dict, base: Path, config_path: Path) -> VoiceSettings:
    stt = table["stt"]
    brain = table["brain"]
    tts = table["tts"]
    return VoiceSettings(
        enabled=table["enabled"],
        stt_url=stt["url"],
        stt_model=stt["model"],
        stt_language=stt["language"],
        brain_model=brain["model"],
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
        max_recording_bytes=table["max_recording_bytes"],
    )


def load_settings(config_path: Path) -> Settings:
    config_path = config_path.resolve()
    raw = read_toml(config_path)
    local_path = config_path.with_name(f"{config_path.stem}.local.toml")
    if local_path.is_file():
        raw = merge_tables(raw, read_toml(local_path))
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
        night_dim=min(max(float(display.get("night_dim", 0)), 0), 0.9),
        user_agent=http["user_agent"],
        http_timeout_seconds=http["timeout_seconds"],
        variables=raw.get("variables", {}),
        sources={name: parse_source(name, table) for name, table in raw.get("sources", {}).items()},
        voice=parse_voice(raw["voice"], base, config_path),
        wake=WakeSettings(
            enabled=raw["voice"]["enabled"] and raw["voice"]["wake"]["enabled"],
            phrase=raw["voice"]["wake"]["phrase"],
            model=(base / raw["voice"]["wake"]["model"]).expanduser().resolve(),
            model_dir=(base / raw["voice"]["wake"]["model_dir"]).expanduser().resolve(),
            threshold=raw["voice"]["wake"]["threshold"],
            silence_seconds=raw["voice"]["wake"]["silence_seconds"],
            no_speech_seconds=raw["voice"]["wake"]["no_speech_seconds"],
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
