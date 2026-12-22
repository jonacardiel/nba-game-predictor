"""Shared prediction logic used by both the CLI (predict.py) and the web
export (export_web.py) — kept in one place so the two can't drift apart.
"""
from __future__ import annotations

import datetime as dt

import pandas as pd

from nba_predictor import data, features, model


def season_of(day: dt.date) -> int:
    """Seasons are named by their ending year and tip off in October."""
    return day.year + (day.month >= 9)


def load_raw_inputs(season: int, refresh: bool = True) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(box, schedules) covering `season` and the season before it."""
    seasons = [season - 1, season]
    refresh_seasons = [season] if refresh else None
    schedules = data.load_schedules(seasons, refresh_seasons)
    if refresh:
        data.update_spreads(schedules[schedules["season"] == season])
        schedules = data.load_schedules(seasons)
    return data.load_box(seasons, refresh_seasons), schedules


def load_games(season: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(team-game features, game-level features) from freshly downloaded data."""
    box, schedules = load_raw_inputs(season)
    team_games = features.build_team_game_features(box, schedules)
    return team_games, features.build_game_features(team_games, schedules)


def predict_day(models: model.Models, games: pd.DataFrame, day) -> pd.DataFrame:
    """Return the prediction table for one game day of `games` (from load_games), sorted by
    home win probability descending. Raises SystemExit with a clear message if there are no
    regular-season games that day or features can't be computed."""
    target = games[games["gameday"] == pd.Timestamp(day)].copy()
    if target.empty:
        raise SystemExit(f"No regular-season games found on {day}.")

    missing = target[features.FEATURE_COLS].isna().any(axis=1)
    if missing.any():
        bad = target.loc[missing, ["home_team", "away_team"]]
        raise SystemExit(f"Missing features for: {bad.to_dict('records')} — run train.py first / check data availability.")

    x = target[features.FEATURE_COLS]
    target["win_prob_home"] = models.win_model.predict_proba(x)[:, 1]
    target["pred_margin_home"] = models.margin_model.predict(x)

    target["ats_pick"] = "N/A"
    target["covers_by"] = float("nan")
    target["ats_cover_prob_home"] = float("nan")
    has_spread = target["spread_line"].notna()
    if has_spread.any():
        sub = target.loc[has_spread]

        # The live pick and its point margin both come from the margin model vs.
        # the spread, so the table is internally consistent (a positive "covers by"
        # always means the picked side is favored to cover, never the opposite).
        covers_by = sub["pred_margin_home"] - sub["spread_line"]
        target.loc[has_spread, "covers_by"] = covers_by
        target.loc[has_spread, "ats_pick"] = covers_by.apply(lambda v: "HOME" if v > 0 else "AWAY")

        # The dedicated logistic-regression ATS classifier's own probability is
        # still reported (as an independent cross-check, not the source of the pick).
        x_ats = sub[model.ATS_FEATURE_COLS]
        target.loc[has_spread, "ats_cover_prob_home"] = models.ats_model.predict_proba(x_ats)[:, 1]

    return target.sort_values("win_prob_home", ascending=False)
