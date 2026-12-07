"""Pair this computer with a Samsung television on the home network, so that
Clank can turn it on and off, change its volume and open its apps.

    uv run python tools/tv_pair.py               # find the television and pair
    uv run python tools/tv_pair.py 192.168.1.50  # pair the one at this address
    uv run python tools/tv_pair.py --forget      # undo it

Run it yourself, with the television on and its remote in your hand: the
television asks on its screen whether to allow "Clank", and you choose Allow.
What it hands back is kept in .cache/tv.json, which Clank cannot read. To
turn the television on from off, it also needs Power On with Mobile switched
on (Settings, General, Network, Expert Settings).
"""

import asyncio
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from desk_display import tv

CACHE = PROJECT / ".cache"


async def main(arguments: list[str]) -> int:
    if arguments == ["--forget"]:
        (CACHE / tv.PAIRING_FILE).unlink(missing_ok=True)
        print("Forgotten. The television may still list Clank under its allowed devices.")
        return 0
    if arguments:
        address = arguments[0]
    else:
        print("Looking for a television on this network...")
        found = await tv.search()
        if not found:
            print("None answered. Is it on, and on the same network as this computer?")
            return 1
        for one in found:
            print(f"  {one['name']} ({one['model']}), {'on' if one['on'] else 'asleep'}")
        if len(found) > 1:
            print("More than one: run this again with the address of the one you mean.")
            return 1
        address = found[0]["address"]
    print(f"Look at the television now and choose Allow. Waiting {tv.ALLOW_SECONDS} seconds...")
    try:
        pairing = await tv.pair(address)
    except tv.TvError as error:
        print(error)
        return 1
    CACHE.mkdir(exist_ok=True)
    tv.save(CACHE, pairing)
    print(f"Paired with {pairing['name']}. Try: Hey Clank, turn the TV down a little.")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
