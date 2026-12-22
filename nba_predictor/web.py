"""Helpers specific to the web export: figuring out which day to show and scoring
how the model's own picks have done so far this season.
"""
from __future__ import annotations

import pandas as pd

from nba_predictor import features, labels, model


def current_game_day(reg: pd.DataFrame, today: pd.Timestamp) -> pd.Timestamp:
    """Today if there are games, else the next game day, else the season's last one."""
    days = reg["gameday"]
    upcoming = days[days >= today]
    return upcoming.min() if not upcoming.empty else days.max()


def _record_str(wins: int, losses: int, pushes: int = 0) -> str:
    return f"{wins}-{losses}-{pushes}" if pushes else f"{wins}-{losses}"


def season_scorecard(models: model.Models, games: pd.DataFrame, season: int) -> dict:
    """Apply the saved models to every completed game this season and compare
    to what actually happened — i.e. how the live picks have performed."""
    reg = labels.add_labels(games[games["season"] == season])
    completed = reg[reg["home_win"].notna() & reg[features.FEATURE_COLS].notna().all(axis=1)]
    result = {
        "games_played": len(completed),
        "straight_up_record": "0-0", "straight_up_pct": None,
        "ats_record": "0-0", "ats_pct": None,
    }
    if completed.empty:
        return result

    total = len(completed)
    correct = int((models.win_model.predict(completed[features.FEATURE_COLS]) == completed["home_win"]).sum())
    result["straight_up_record"] = _record_str(correct, total - correct)
    result["straight_up_pct"] = round(correct / total, 3)

    ats_games = completed[completed["home_cover"].notna()]
    if not ats_games.empty:
        total = len(ats_games)
        correct = int((model.ats_pick_home(models, ats_games) == (ats_games["home_cover"] == 1)).sum())
        result["ats_record"] = _record_str(correct, total - correct, int(completed["push"].sum()))
        result["ats_pct"] = round(correct / total, 3)
    return result
