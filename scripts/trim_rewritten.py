#!/usr/bin/env python3
"""Cut content/revision-1/<id>.json down to replay data once content/course/<id>.md exists.

Run: python3 scripts/trim_rewritten.py
The site never shows the removed text again; Git history keeps it.
"""
from pathlib import Path

from build_course import COURSE, EARLIER, replay_view
from build_render import encoded
from build_validate import load_json

ROOT = Path(__file__).resolve().parent.parent


def main():
    for path in sorted((ROOT / EARLIER).glob("*.json")):
        item = load_json(path.read_bytes(), path.name)
        if "summary" in item and (ROOT / COURSE / (path.stem + ".md")).is_file():
            path.write_bytes(encoded(replay_view(item)))
            print("trimmed", path.name)


if __name__ == "__main__":
    main()
