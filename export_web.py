"""Generate the JSON the static site (docs/) reads:
  - docs/data/days.json                  manifest of game days
  - docs/data/predictions/{date}.json    one file per game day, fetched on demand
  - docs/data/history.json               daily spread/win-prob snapshots in the week before each game
  - docs/data/performance.json           backtest history + live season scorecard
  - docs/data/race.json, bracket.json    season simulation

Usage:
    python export_web.py
"""
from __future__ import annotations

import datetime as dt
import json
import traceback
from pathlib import Path

import pandas as pd

from nba_predictor import data, features, model, season_sim, web
from nba_predictor.predict_core import load_games, load_raw_inputs, predict_day, season_of

DOCS_DIR = Path(__file__).resolve().parent / "docs"
DATA_DIR = DOCS_DIR / "data"
DAYS_DIR = DATA_DIR / "predictions"
DAYS_DIR.mkdir(parents=True, exist_ok=True)

SNAPSHOT_DAYS = 7  # start charting a game this many days out


def _relative_luminance(hex_color: str) -> float:
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def _team_lookup(reg: pd.DataFrame) -> dict:
    lookup = {}
    for row in reg.drop_duplicates("home_team", keep="last").itertuples():
        colors = [f"#{c}" for c in (row.home_color, row.home_alternate_color) if isinstance(c, str) and len(c) == 6]
        # Navy and black primaries vanish against the near-black page, so prefer whichever
        # official color is readable, and offer the other to charts that must tell teams apart.
        readable = [c for c in colors if _relative_luminance(c) >= 0.12]
        fallback = max(colors, key=_relative_luminance, default="#8a93a5")
        lookup[row.home_team] = {
            "name": row.home_display_name,
            "color": readable[0] if readable else fallback,
            "colors": readable or [fallback],
        }
    return lookup


def _num(value):
    return None if pd.isna(value) else round(float(value), 3)


def _write(path: Path, payload) -> None:
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8", newline="\n")


def _day_status(day_games: pd.DataFrame) -> str:
    final = day_games["home_score"].notna()
    return "final" if final.all() else "live" if final.any() else "upcoming"


def build_day_payload(models: model.Models, games: pd.DataFrame, ranks: dict, day: pd.Timestamp, team_info: dict) -> dict:
    target = predict_day(models, games, day).sort_values(["gametime", "game_id"])
    out = []
    for _, row in target.iterrows():
        detail = {}
        for side in ("home", "away"):
            for col in (*features.STAT_COLS, "rest"):
                detail[f"{side}_{col}"] = _num(row[f"{side}_{col}"])
            for col in features.RATE_COLS:
                detail[f"{side}_{col}_rank"] = int(ranks[col].at[day, row[f"{side}_team"]])
        out.append({
            "game_id": row["game_id"],
            "away_team": row["away_team"],
            "home_team": row["home_team"],
            "away_color": team_info[row["away_team"]]["color"],
            "home_color": team_info[row["home_team"]]["color"],
            "gameday": str(day.date()),
            "gametime": row["gametime"],
            "win_prob_home": _num(row["win_prob_home"]),
            "pred_margin_home": _num(row["pred_margin_home"]),
            "spread_line": _num(row["spread_line"]),
            "ats_pick": row["ats_pick"],
            "covers_by": _num(row["covers_by"]),
            "ats_cover_prob_home": _num(row["ats_cover_prob_home"]),
            "home_score": _num(row["home_score"]),
            "away_score": _num(row["away_score"]),
            "final": bool(pd.notna(row["home_score"])),
            "detail": detail,
        })
    return {"date": str(day.date()), "games": out}


def write_day(payload: dict) -> None:
    """Leave the file alone when nothing in it changed, so daily commits only carry real updates."""
    path = DAYS_DIR / f"{payload['date']}.json"
    if path.exists() and json.loads(path.read_text(encoding="utf-8")).get("games") == payload["games"]:
        return
    _write(path, {**payload, "last_updated": dt.datetime.now(dt.timezone.utc).isoformat()})


def update_history(history: dict, day_payload: dict, today: dt.date) -> dict:
    """Pre-game snapshots only: anything taken on a later day than the game isn't line movement."""
    date = dt.date.fromisoformat(day_payload["date"])
    if not 0 <= (date - today).days <= SNAPSHOT_DAYS:
        return history
    for game in day_payload["games"]:
        if game["final"]:
            continue
        entries = [e for e in history.get(game["game_id"], []) if e["date"] != today.isoformat()]
        history[game["game_id"]] = [*entries, {
            "date": today.isoformat(),
            "spread_line": game["spread_line"],
            "win_prob_home": game["win_prob_home"],
        }]
    return history


def build_performance_payload(models: model.Models, games: pd.DataFrame, season: int) -> dict:
    return {
        "generated": dt.datetime.now(dt.timezone.utc).isoformat(),
        "backtest_by_season": json.loads((model.MODELS_DIR / "backtest.json").read_text()),
        "current_season": season,
        "current_season_scorecard": web.season_scorecard(models, games, season),
    }


def build_sim_payloads(models: model.Models, season: int, today: pd.Timestamp, team_info: dict) -> tuple[dict, dict]:
    """(title race, playoff bracket) — both from the same Monte Carlo run."""
    # main() just refreshed the cache, so no need to re-download.
    box, schedules = load_raw_inputs(season, refresh=False)
    race, latest = season_sim.finals_race(models, box, schedules, season, today)
    for team, entry in race["teams"].items():
        entry.update(team_info[team])
    meta = {"season": season, "generated": dt.datetime.now(dt.timezone.utc).isoformat()}
    return {**meta, **race}, {**meta, "teams": team_info, **season_sim.project_bracket(latest)}


def main() -> None:
    models = model.Models.load()
    today = data.today_et()
    season = season_of(today.date())
    team_games, games = load_games(season)
    reg = games[games["season"] == season]
    team_info = _team_lookup(reg)
    ranks = features.league_ranks(team_games, season)
    days = sorted(reg["gameday"].unique())
    current = web.current_game_day(reg, today)
    print(f"Season {season - 1}-{season % 100:02d}: exporting {len(days)} game days (current: {current.date()})")

    history_path = DATA_DIR / "history.json"
    history = json.loads(history_path.read_text(encoding="utf-8")) if history_path.exists() else {}
    history = {gid: entries for gid, entries in history.items() if gid in set(reg["game_id"])}

    day_meta = []
    for day in days:
        payload = build_day_payload(models, reg, ranks, day, team_info)
        write_day(payload)
        history = update_history(history, payload, today.date())
        day_meta.append({"date": payload["date"], "games": len(payload["games"]), "status": _day_status(reg[reg["gameday"] == day])})
    # A rescheduled game can empty a day; its old file must not linger.
    for path in DAYS_DIR.glob("*.json"):
        if path.stem not in {d["date"] for d in day_meta}:
            path.unlink()

    _write(history_path, history)
    _write(DATA_DIR / "days.json", {
        "season": season,
        "current_day": str(current.date()),
        "generated": dt.datetime.now(dt.timezone.utc).isoformat(),
        "days": day_meta,
    })
    _write(DATA_DIR / "performance.json", build_performance_payload(models, reg, season))
    print(f"Wrote {len(days)} day files, history, manifest and scorecard")

    print("Simulating the season (Road to the Finals + playoff bracket)...")
    try:
        race, bracket = build_sim_payloads(models, season, today, team_info)
    except Exception:
        # The daily picks above are the core of the site — don't let the season sim block
        # them from publishing. Keep the last race/bracket files and flag the failure as an
        # error annotation on the Actions run.
        traceback.print_exc()
        print("::error title=Season simulation failed::Title race and bracket were not updated; see log.")
        return
    _write(DATA_DIR / "race.json", race)
    _write(DATA_DIR / "bracket.json", bracket)
    print("Wrote race.json and bracket.json")


if __name__ == "__main__":
    main()
