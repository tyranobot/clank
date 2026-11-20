"""Run the display server: python -m desk_display [--config PATH]"""

import argparse
import socket
from pathlib import Path

import uvicorn

from desk_display.config import load_settings
from desk_display.server import create_app


def bind(host: str, port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    listener = socket.socket(family, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind((host, port))
    return listener


def main() -> None:
    parser = argparse.ArgumentParser(description="Desk Display server")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    args = parser.parse_args()
    settings = load_settings(args.config)
    listeners = [bind(host, settings.port) for host in settings.hosts]
    uvicorn.Server(uvicorn.Config(create_app(settings))).run(sockets=listeners)


if __name__ == "__main__":
    main()
