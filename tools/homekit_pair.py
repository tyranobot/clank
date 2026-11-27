"""Pair this computer with a HomeKit device on the home network, so Clank's
`homekit` source can read it.

    uv run python tools/homekit_pair.py            # list what is there
    uv run python tools/homekit_pair.py thermostat # pair, under that name

Run it yourself, at this computer. It asks for the eight-digit code the device
shows (on an ecobee: Menu, Settings, HomeKit). The keys it is given are kept
in .cache/homekit.json, which Clank cannot read. A device belongs to one
HomeKit home at a time: one already in Apple's Home app must be removed from
it first.
"""

import asyncio
import json
import re
import sys
from pathlib import Path

from aiohomekit import Controller
from zeroconf.asyncio import AsyncServiceBrowser, AsyncZeroconf

PROJECT = Path(__file__).resolve().parents[1]
KEYS = PROJECT / ".cache" / "homekit.json"
HAP_TYPES = ["_hap._tcp.local.", "_hap._udp.local."]
MAX_DEVICES = 8
SEARCH_SECONDS = 6


async def main(name: str | None) -> int:
    if name is not None and not re.fullmatch(r"[a-z][a-z0-9_]{0,30}", name):
        print("The name must be lower-case letters, digits and underscores.")
        return 1
    zeroconf = AsyncZeroconf()
    browser = AsyncServiceBrowser(zeroconf.zeroconf, HAP_TYPES, handlers=[lambda **_: None])
    controller = Controller(async_zeroconf_instance=zeroconf)
    await controller.async_start()
    try:
        if KEYS.exists():
            controller.load_data(str(KEYS))
        await asyncio.sleep(SEARCH_SECONDS)
        found = [device async for device in controller.async_discover()]
        if not found:
            print("No HomeKit device is announcing itself on this network.")
            return 1
        for number, device in enumerate(found, 1):
            state = "already paired with something" if device.paired else "ready to pair"
            print(f"{number}. {device.description.name} ({device.description.model}): {state}")
        if name is None:
            print("\nTo pair one, run this again with a name for it, such as: thermostat")
            return 0
        if name in controller.aliases:
            print(f'"{name}" is already paired here.')
            return 1
        if len(controller.aliases) >= MAX_DEVICES:
            print(f"At most {MAX_DEVICES} devices can be paired.")
            return 1
        ready = [device for device in found if not device.paired]
        if not ready:
            print("\nNothing is ready to pair. Open the device's HomeKit screen and try again.")
            return 1
        device = ready[0]
        if len(ready) > 1:
            device = ready[int(input("Which number? ")) - 1]
        finish = await device.async_start_pairing(name)
        code = re.sub(r"\D", "", input(f"The code {device.description.name} shows: "))
        if len(code) != 8:
            print("The code has eight digits.")
            return 1
        pairing = await finish(f"{code[:3]}-{code[3:5]}-{code[5:]}")
        # Written at once, and by hand: the keys exist nowhere else, and the
        # library's own save only knows pairings it loaded from a file.
        kept = json.loads(KEYS.read_text()) if KEYS.exists() else {}
        kept[name] = pairing.pairing_data
        KEYS.parent.mkdir(parents=True, exist_ok=True)
        KEYS.write_text(json.dumps(kept, indent=2))
        KEYS.chmod(0o600)
        if name not in json.loads(KEYS.read_text()):
            print(
                "Paired, but the keys could not be saved. Reset HomeKit on the device and try again."
            )
            return 1
        print(
            f'Paired, and the keys are saved. A "homekit" source with device = "{name}" can read it now.'
        )
        return 0
    finally:
        await controller.async_stop()
        await browser.async_cancel()
        await zeroconf.async_close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else None)))
