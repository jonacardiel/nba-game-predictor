"""Feature engineering: offensive/defensive rating, pace, rest days and back-to-backs —
all computed using only information available strictly before each game (no leakage
from the game being predicted).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

REGRESSION_GAMES = 7  # shrinkage strength toward prior-season rate (higher = slower to trust in-season data)
MAX_REST = 7  # season openers and the All-Star break count as "fully rested"

RATE_COLS = ["off_rating", "def_rating", "pace"]
STAT_COLS = RATE_COLS + ["b2b"]
FEATURE_COLS = [f"home_{c}" for c in STAT_COLS] + [f"away_{c}" for c in STAT_COLS] + ["rest_diff"]


def _team_games(box: pd.DataFrame, schedules: pd.DataFrame) -> pd.DataFrame:
    """Two rows per scheduled game (one per team), including games not played yet (zero possessions)."""
    base = ["season", "game_id", "gameday", "status_period"]
    tg = pd.concat(
        [schedules[base + [f"{side}_team"]].rename(columns={f"{side}_team": "team"}) for side in ("home", "away")],
        ignore_index=True,
    )
    b = box[["game_id", "team", "team_score"]].copy()
    # Standard box-score estimate of possessions; 0.44 is the share of free throws that end one.
    b["poss"] = (
        box["field_goals_attempted"] - box["offensive_rebounds"]
        + box["total_turnovers"].fillna(box["turnovers"]) + 0.44 * box["free_throws_attempted"]
    )
    b = b.dropna()
    game = b.groupby("game_id").agg(total=("team_score", "sum"), poss=("poss", "mean"), teams=("team", "size"))
    b = b[["game_id", "team", "team_score"]].merge(game[game["teams"] == 2], on="game_id")
    b["pts_against"] = b["total"] - b["team_score"]

    tg = tg.merge(b[["game_id", "team", "team_score", "pts_against", "poss"]], on=["game_id", "team"], how="left")
    stats = ["team_score", "pts_against", "poss"]
    tg[stats] = tg[stats].astype(float).fillna(0.0)
    overtimes = (tg["status_period"].fillna(4).astype(float) - 4).clip(lower=0)
    tg["poss48"] = tg["poss"] * 48 / (48 + 5 * overtimes)
    return tg.sort_values(["season", "team", "gameday", "game_id"]).reset_index(drop=True)


def _rates(points_for, points_against, poss, poss48, games) -> pd.DataFrame:
    return pd.DataFrame({
        "off_rating": 100 * points_for / poss.replace(0, np.nan),
        "def_rating": 100 * points_against / poss.replace(0, np.nan),
        "pace": poss48 / games.replace(0, np.nan),
    })


def build_team_game_features(box: pd.DataFrame, schedules: pd.DataFrame) -> pd.DataFrame:
    """One row per (game_id, team) with leakage-safe features."""
    tg = _team_games(box, schedules)
    tg["played"] = (tg["poss"] > 0).astype(int)  # unplayed games must not count toward "games so far"
    totals = ["team_score", "pts_against", "poss", "poss48", "played"]

    before = tg.groupby(["season", "team"])[totals].cumsum() - tg[totals]
    ytd = _rates(*(before[c] for c in totals))

    season = tg.groupby(["season", "team"])[totals].sum()
    prior = _rates(*(season[c] for c in totals)).reset_index()
    prior["season"] += 1  # last season's final rates are this season's starting point
    prior = tg[["season", "team"]].merge(prior, on=["season", "team"], how="left")[RATE_COLS]

    weight_prior = REGRESSION_GAMES / (before["played"] + REGRESSION_GAMES)
    for col in RATE_COLS:
        tg[col] = weight_prior * prior[col] + (1 - weight_prior) * ytd[col].fillna(prior[col])

    days = tg.groupby(["season", "team"])["gameday"].diff().dt.days
    tg["rest"] = days.fillna(MAX_REST).clip(upper=MAX_REST)
    tg["b2b"] = (tg["rest"] == 1).astype(int)
    return tg[["season", "game_id", "gameday", "team", *STAT_COLS, "rest"]]


def build_game_features(team_games: pd.DataFrame, schedules: pd.DataFrame) -> pd.DataFrame:
    """Merge home/away team features onto every scheduled game."""
    games = schedules
    for side in ("home", "away"):
        stats = team_games[["game_id", "team", *STAT_COLS, "rest"]]
        games = games.merge(
            stats.rename(columns={c: f"{side}_{c}" for c in ["team", *STAT_COLS, "rest"]}),
            on=["game_id", f"{side}_team"], how="left",
        )
    games["rest_diff"] = games["home_rest"] - games["away_rest"]
    return games


def league_ranks(team_games: pd.DataFrame, season: int) -> dict[str, pd.DataFrame]:
    """Per stat, a gameday x team table of 1-30 ranks using only games before that day."""
    tg = team_games[team_games["season"] == season]
    ranks = {}
    for col in RATE_COLS:
        # A team idle that day has the same stats it will carry into its next game.
        table = tg.pivot(index="gameday", columns="team", values=col).bfill().ffill()
        ranks[col] = table.rank(axis=1, ascending=col == "def_rating", method="min").astype(int)
    return ranks
