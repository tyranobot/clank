"""The health of the computer the display server runs on: how busy its
processor is, how full its memory and disks are, what it sends and receives,
and which programs are using the most.

Options:
  disks     folders whose disks to report (default: the disk the system is on)
  services  programs on this computer to check are answering, each
            {name = "Speech to text", port = 8011}. Only this computer is
            ever tried, never another address.

Nothing here depends on one operating system: the figures come from psutil,
and whatever a system does not report (temperatures on a Mac, a battery on a
desktop) is left out.

The first read starts a sampler that notes the load every SAMPLE_SECONDS for
as long as the server runs, so that a chart has a past to show. It is kept in
memory only: the last RECENT_SAMPLES as they were, and HISTORY_POINTS
averages of AVERAGE_OVER samples each (two hours).

The data is {"name", "system", "chip", "cores", "booted_at", "cpu", "memory",
"disks", "network", "temperatures", "battery", "processes", "server",
"services", "recent", "history"}. Sizes are bytes, rates bytes a second,
shares percentages of the whole computer.
"""

import asyncio
import os
import platform
import socket
import time
from collections import deque
from pathlib import Path

import psutil

from desk_display.sources import FetchContext, Provider, Source

SAMPLE_SECONDS = 5
# Five minutes as sampled, for the small trend line in a tile.
RECENT_SAMPLES = 60
# Two hours of half-minute averages, for the chart.
AVERAGE_OVER = 6
HISTORY_POINTS = 240
# How many programs are listed: the busiest and the largest, together.
TOP_PROCESSES = 10
SERVICE_WAIT_SECONDS = 1.5
FIELDS = ("cpu", "memory", "received", "sent")

STARTED_AT = time.time()


def network_counters() -> tuple[int, int]:
    """Bytes received and sent since the computer started, over its real
    connections. What it says to itself is left out, and so are tunnels (a
    VPN), whose traffic is already counted on the connection that carries it."""
    try:
        skipped = {
            name
            for name, state in psutil.net_if_stats().items()
            if {"loopback", "pointopoint"} & set(state.flags.split(","))
        }
    except OSError:
        skipped = set()
    received = sent = 0
    for name, counters in psutil.net_io_counters(pernic=True).items():
        if name not in skipped:
            received += counters.bytes_recv
            sent += counters.bytes_sent
    return received, sent


class Sampler:
    """The load, noted every few seconds for the life of the server."""

    def __init__(self) -> None:
        self.task: asyncio.Task | None = None
        self.recent: deque[dict] = deque(maxlen=RECENT_SAMPLES)
        self.history: deque[dict] = deque(maxlen=HISTORY_POINTS)
        self.gathering: list[dict] = []
        self.cores: list[float] = []
        self.counters = network_counters()
        self.counted_at = time.monotonic()
        # The first reading of each of these measures from now.
        psutil.cpu_percent(None, percpu=True)

    def start(self) -> None:
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self.run())

    async def run(self) -> None:
        while True:
            await asyncio.sleep(SAMPLE_SECONDS)
            self.sample()

    def sample(self) -> None:
        self.cores = psutil.cpu_percent(None, percpu=True)
        counters = network_counters()
        now = time.monotonic()
        seconds = max(now - self.counted_at, 0.001)
        memory = psutil.virtual_memory()
        sample = {
            "time": round(time.time()),
            "cpu": round(sum(self.cores) / max(len(self.cores), 1), 1),
            "memory": round(100 * (memory.total - memory.available) / memory.total, 1),
            # A counter that went backwards was reset; count that as nothing.
            "received": round(max(counters[0] - self.counters[0], 0) / seconds),
            "sent": round(max(counters[1] - self.counters[1], 0) / seconds),
        }
        self.counters, self.counted_at = counters, now
        self.recent.append(sample)
        self.gathering.append(sample)
        if len(self.gathering) >= AVERAGE_OVER:
            average = {"time": self.gathering[-1]["time"]}
            for field in FIELDS:
                average[field] = round(sum(one[field] for one in self.gathering) / AVERAGE_OVER, 1)
            self.history.append(average)
            self.gathering = []

    @staticmethod
    def columns(samples: deque[dict]) -> dict:
        """Samples as one list per figure, which is what a chart wants."""
        return {
            "times": [one["time"] for one in samples],
            **{field: [one[field] for one in samples] for field in FIELDS},
        }


SAMPLER: Sampler | None = None


def system_name() -> str:
    system = platform.system()
    if system == "Darwin":
        return f"macOS {platform.mac_ver()[0]}".strip()
    if system == "Linux":
        try:
            return platform.freedesktop_os_release().get("PRETTY_NAME", "Linux")
        except OSError:
            return f"Linux {platform.release()}"
    return f"{system} {platform.release()}".strip()


def disk(folder: str) -> dict | None:
    try:
        usage = psutil.disk_usage(str(Path(folder).expanduser()))
    except OSError:
        return None
    # Counted as a person would: whatever is not free is used.
    used = usage.total - usage.free
    return {
        "name": folder,
        "total": usage.total,
        "used": used,
        "free": usage.free,
        "percent": round(100 * used / usage.total, 1) if usage.total else 0,
    }


def processes(cores: int) -> list[dict]:
    """The programs using the most processor and the most memory, those of
    one name counted together. Only names are read, never what a program was
    started with, which can hold secrets. A share is measured since the last
    time this was called."""
    groups: dict[str, dict] = {}
    for process in psutil.process_iter(["name", "cpu_percent", "memory_info"]):
        name = process.info["name"] or "Unnamed"
        if process.pid == os.getpid():
            name = "Clank's display server"
        memory = process.info["memory_info"]
        group = groups.setdefault(name, {"name": name, "count": 0, "cpu": 0.0, "memory": 0})
        group["count"] += 1
        # psutil counts one whole core as 100; here 100 is the whole computer.
        group["cpu"] += (process.info["cpu_percent"] or 0.0) / cores
        group["memory"] += memory.rss if memory else 0
    listed = list(groups.values())
    busiest = sorted(listed, key=lambda group: group["cpu"], reverse=True)[:TOP_PROCESSES]
    largest = sorted(listed, key=lambda group: group["memory"], reverse=True)[:TOP_PROCESSES]
    chosen = {group["name"]: group for group in [*busiest, *largest]}
    return [{**group, "cpu": round(group["cpu"], 1)} for group in chosen.values()]


def this_server() -> dict:
    process = psutil.Process()
    with process.oneshot():
        return {"started_at": STARTED_AT, "memory": process.memory_info().rss}


async def answering(service: dict) -> dict:
    """Whether something on this computer is listening on the service's port."""
    name = str(service.get("name", "Service"))
    try:
        _reader, writer = await asyncio.wait_for(
            asyncio.open_connection("127.0.0.1", int(service["port"])), SERVICE_WAIT_SECONDS
        )
    except (OSError, TimeoutError, KeyError, TypeError, ValueError):
        return {"name": name, "up": False}
    writer.close()
    return {"name": name, "up": True}


def temperatures() -> list[dict]:
    read = getattr(psutil, "sensors_temperatures", None)
    try:
        sensors = read() if read else {}
    except OSError:
        sensors = {}
    return [
        {"name": reading.label or name, "celsius": round(reading.current, 1)}
        for name, readings in sensors.items()
        for reading in readings
        if reading.current
    ]


def battery() -> dict | None:
    read = getattr(psutil, "sensors_battery", None)
    state = read() if read else None
    if state is None:
        return None
    return {"percent": round(state.percent), "plugged_in": bool(state.power_plugged)}


async def fetch_computer(source: Source, context: FetchContext, key: str) -> dict:
    global SAMPLER
    if SAMPLER is None:
        SAMPLER = Sampler()
        await asyncio.sleep(0.5)
        SAMPLER.sample()
    SAMPLER.start()
    sampler = SAMPLER
    cores = psutil.cpu_count() or 1
    memory = psutil.virtual_memory()
    swap = psutil.swap_memory()
    latest = sampler.recent[-1]
    try:
        load = [round(value, 2) for value in psutil.getloadavg()]
    except OSError:
        load = []
    folders = source.options.get("disks") or [Path.home().anchor]
    services = source.options.get("services") or []
    return {
        "name": socket.gethostname().removesuffix(".local"),
        "system": system_name(),
        "chip": platform.machine(),
        "cores": cores,
        "booted_at": psutil.boot_time(),
        "cpu": {"percent": latest["cpu"], "cores": sampler.cores, "load": load},
        "memory": {
            "total": memory.total,
            "used": memory.total - memory.available,
            "percent": latest["memory"],
            "swap_total": swap.total,
            "swap_used": swap.used,
        },
        "disks": [found for found in map(disk, folders) if found],
        "network": {
            "received_per_second": latest["received"],
            "sent_per_second": latest["sent"],
            "received": sampler.counters[0],
            "sent": sampler.counters[1],
        },
        "temperatures": temperatures(),
        "battery": battery(),
        "processes": await asyncio.to_thread(processes, cores),
        "server": this_server(),
        "services": list(await asyncio.gather(*(answering(one) for one in services))),
        "recent": Sampler.columns(sampler.recent),
        "history": Sampler.columns(sampler.history),
    }


def constant_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return ""


COMPUTER_PROVIDER = Provider(key=constant_key, fetch=fetch_computer)
