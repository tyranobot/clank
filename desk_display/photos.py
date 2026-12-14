"""The photographs a display shows as its screensaver.

They are whatever pictures a person has put in one folder (`photos_dir` under
[display] in the config, `photos/` beside it unless set otherwise). The server
only reads the folder: it lists the pictures a browser can show and hands one
over by name. Nothing is written, resized or kept, and a name is only ever
looked up in the folder's own listing, so no other file can be asked for.
"""

from pathlib import Path

# What a browser shows without help, and the most of them a display is told of.
PICTURE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}
MAX_PHOTOS = 400
MAX_PHOTO_BYTES = 25_000_000


def pictures(folder: Path) -> dict[str, Path]:
    """The pictures in the folder by name, the newest first; none if it is not there."""
    if not folder.is_dir():
        return {}
    found = []
    for path in folder.iterdir():
        if path.name.startswith(".") or path.suffix.lower() not in PICTURE_TYPES:
            continue
        try:
            about = path.stat()
        except OSError:
            continue
        if path.is_file() and 0 < about.st_size <= MAX_PHOTO_BYTES:
            found.append((about.st_mtime, path))
    found.sort(key=lambda pair: pair[0], reverse=True)
    return {path.name: path for _when, path in found[:MAX_PHOTOS]}
