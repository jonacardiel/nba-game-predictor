"""One-time download of team logos into docs/assets/logos/ so the site is
self-contained (no hotlinking a third-party CDN that could reorganize).

Resized to 96x96 — the site only ever displays them small, so ESPN's 500px
originals are dead weight.

Usage (one-off, so Pillow isn't in requirements.txt):
    pip install Pillow
    python scripts/fetch_logos.py
"""
from __future__ import annotations

import io
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from nba_predictor import data  # noqa: E402
from nba_predictor.predict_core import season_of  # noqa: E402

OUT_DIR = data.ROOT / "docs" / "assets" / "logos"


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    teams = data.load_schedules([season_of(data.today_et().date())]).drop_duplicates("home_team")
    for row in teams.itertuples():
        # The page is near-black, so use ESPN's dark-background version of each logo.
        img = Image.open(io.BytesIO(data._get(row.home_logo.replace("/500/", "/500-dark/")))).convert("RGBA")
        img.thumbnail((96, 96), Image.LANCZOS)
        img.save(OUT_DIR / f"{row.home_team}.png", optimize=True)
        print(f"  {row.home_team}")


if __name__ == "__main__":
    main()
