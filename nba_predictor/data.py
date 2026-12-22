"""sportsdataverse + ESPN loaders with local caching (one parquet per season/dataset, one CSV of spreads).

A season is named by the year it ends in: 2027 is 2026-27."""
from __future__ import annotations

import io
import json
import statistics
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "data" / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
SPREADS_PATH = ROOT / "data" / "spreads.csv"  # committed, so daily runs only fetch new games

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
ODDS_URL = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/{0}/competitions/{0}/odds"

# ESPN's short codes -> the NBA's own.
TEAM_ALIASES = {"GS": "GSW", "NY": "NYK", "SA": "SAS", "NO": "NOP", "UTAH": "UTA", "WSH": "WAS"}
EAST = {"ATL", "BKN", "BOS", "CHA", "CHI", "CLE", "DET", "IND", "MIA", "MIL", "NYK", "ORL", "PHI", "TOR", "WAS"}
WEST = {"DAL", "DEN", "GSW", "HOU", "LAC", "LAL", "MEM", "MIN", "NOP", "OKC", "PHX", "POR", "SAC", "SAS", "UTA"}

SCHEDULE_COLS = [
    "game_id", "season", "season_type", "type_abbreviation", "status_type_name", "status_type_completed",
    "status_period", "game_date", "game_date_time", "home_abbreviation", "away_abbreviation",
    "home_score", "away_score", "home_display_name", "home_color", "home_alternate_color", "home_logo",
]
BOX_COLS = [
    "game_id", "season", "team_abbreviation", "team_score", "field_goals_attempted", "free_throws_attempted",
    "offensive_rebounds", "total_turnovers", "turnovers",
]
LINE_DAYS_AHEAD = 2  # books post NBA lines about a day before tip-off


def today_et() -> pd.Timestamp:
    """The NBA's calendar day; CI machines run on UTC."""
    return pd.Timestamp.now("America/New_York").normalize().tz_localize(None)


def _get(url: str) -> bytes:
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as resp:
                return resp.read()
        except urllib.error.HTTPError as err:
            if err.code == 404 or attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
        time.sleep(2 ** attempt)


def _load_cached(name, url, cols, clean, seasons, refresh_seasons) -> pd.DataFrame:
    """One parquet file per season under CACHE_DIR; re-download only seasons in refresh_seasons."""
    refresh_seasons = set(refresh_seasons or [])
    frames = []
    for season in seasons:
        path = CACHE_DIR / f"{name}_{season}.parquet"
        if season in refresh_seasons or not path.exists():
            raw = pd.read_parquet(io.BytesIO(_get(url.format(RELEASES, season))), columns=cols)
            clean(raw).to_parquet(path)
        frames.append(pd.read_parquet(path))
    return pd.concat(frames, ignore_index=True)


def clean_schedule(raw: pd.DataFrame) -> pd.DataFrame:
    """Games that count in the standings, with unplayed scores blank instead of ESPN's 0-0."""
    df = raw.copy()
    for side in ("home", "away"):
        df[f"{side}_team"] = df[f"{side}_abbreviation"].replace(TEAM_ALIASES)
    counts = (
        (df["season_type"] == 2)
        & df["home_team"].isin(EAST | WEST) & df["away_team"].isin(EAST | WEST)  # no All-Star teams
        & (df["type_abbreviation"] != "CC")  # the NBA Cup final isn't a standings game
        & ~df["status_type_name"].isin(["STATUS_POSTPONED", "STATUS_CANCELED"])  # makeups are listed separately
    )
    df = df[counts].drop_duplicates("game_id")
    unplayed = ~df["status_type_completed"].fillna(False).astype(bool)
    for col in ("home_score", "away_score"):
        df[col] = pd.to_numeric(df[col]).astype(float).mask(unplayed)
    df["game_id"] = df["game_id"].astype(str)
    df["gameday"] = pd.to_datetime(df["game_date"].astype(str))
    df["gametime"] = pd.to_datetime(df["game_date_time"]).dt.strftime("%H:%M")
    return df.drop(columns=["season_type", "type_abbreviation", "status_type_name", "status_type_completed",
                            "game_date", "game_date_time", "home_abbreviation", "away_abbreviation"]
                   ).sort_values(["gameday", "gametime", "game_id"]).reset_index(drop=True)


def _clean_box(raw: pd.DataFrame) -> pd.DataFrame:
    df = raw.rename(columns={"team_abbreviation": "team"})
    df["team"] = df["team"].replace(TEAM_ALIASES)
    df["game_id"] = df["game_id"].astype(str)
    return df.drop_duplicates(["game_id", "team"])


def load_box(seasons: list[int], refresh_seasons: list[int] | None = None) -> pd.DataFrame:
    return _load_cached("box", "{}/espn_nba_team_boxscores/team_box_{}.parquet", BOX_COLS, _clean_box, seasons, refresh_seasons)


def load_schedules(seasons: list[int], refresh_seasons: list[int] | None = None) -> pd.DataFrame:
    """Regular-season schedule with the stored spreads attached (run update_spreads first for fresh ones)."""
    games = _load_cached("schedules", "{}/espn_nba_schedules/nba_schedule_{}.parquet", SCHEDULE_COLS, clean_schedule,
                         seasons, refresh_seasons)
    return games.merge(_read_spreads()[["game_id", "spread_line"]], on="game_id", how="left")


def _read_spreads() -> pd.DataFrame:
    if not SPREADS_PATH.exists():
        return pd.DataFrame({"game_id": pd.Series(dtype=str), "spread_line": pd.Series(dtype=float),
                             "closed": pd.Series(dtype=bool)})
    return pd.read_csv(SPREADS_PATH, dtype={"game_id": str})


def consensus_spread(items: list[dict]) -> float | None:
    """Median pre-game line across books, to the half point. ESPN writes a home favorite as a
    negative number; here positive means the home team is favored by that many points."""
    lines = [
        o["spread"] for o in items
        if o.get("spread") is not None and not any(w in o["provider"]["name"].lower() for w in ("live", "opening"))
    ]
    return -round(statistics.median(lines) * 2) / 2 + 0.0 if lines else None


def _fetch_spread(game_id: str) -> tuple[str, float | None, bool]:
    """(game_id, line, fetched OK)."""
    try:
        return game_id, consensus_spread(json.loads(_get(ODDS_URL.format(game_id)))["items"]), True
    except urllib.error.HTTPError as err:
        return game_id, None, err.code == 404
    except (OSError, ValueError, KeyError):
        return game_id, None, False


def update_spreads(schedules: pd.DataFrame) -> None:
    """Fetch closing lines for finished games not stored yet, and current lines for games about to tip."""
    stored = {r.game_id: (r.spread_line, bool(r.closed)) for r in _read_spreads().itertuples()}
    done = schedules["home_score"].notna()
    closed = {gid for gid, (_, final) in stored.items() if final}
    soon = ~done & schedules["gameday"].between(today_et(), today_et() + pd.Timedelta(days=LINE_DAYS_AHEAD))
    todo = schedules[(done & ~schedules["game_id"].isin(closed)) | soon]
    if todo.empty:
        return
    is_done = dict(zip(todo["game_id"], done[todo.index]))
    print(f"Fetching spreads for {len(todo)} games...")
    failed = 0
    with ThreadPoolExecutor(8) as pool:
        for n, (gid, line, ok) in enumerate(pool.map(_fetch_spread, todo["game_id"]), 1):
            if not ok:
                failed += 1  # left out, so the next run retries it
            else:
                if line is None and gid in stored:
                    line = stored[gid][0]  # a book pulled its line; keep the last one seen
                stored[gid] = (line, bool(is_done[gid]))
            if n % 1000 == 0:
                print(f"  {n}/{len(todo)}", flush=True)
                _write_spreads(stored)
    _write_spreads(stored)
    if failed:
        print(f"::warning::{failed} of {len(todo)} spread lookups failed; they will be retried next run.")


def _write_spreads(stored: dict) -> None:
    rows = [(gid, line, closed) for gid, (line, closed) in sorted(stored.items())]
    pd.DataFrame(rows, columns=["game_id", "spread_line", "closed"]).to_csv(SPREADS_PATH, index=False, lineterminator="\n")
