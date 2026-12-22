"""Assert-based checks for the rules that would break silently.
Run: python tests/check_core.py  — exits non-zero on the first failure. CI runs it before every export."""
import datetime as dt
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from export_web import update_history  # noqa: E402
from nba_predictor import data, features, labels, season_sim, web  # noqa: E402


def check_ats_label_sign():
    # spread_line = 3 means home favored by 3.
    g = labels.add_labels(pd.DataFrame({"home_score": [107, 102, 103, 100], "away_score": [100, 100, 100, 101],
                                        "spread_line": [3.0, 3.0, 3.0, -3.0]}))
    assert g["home_cover"].iloc[0] == 1, "home favored by 3 winning by 7 must cover"
    assert g["home_cover"].iloc[1] == 0, "home favored by 3 winning by 2 must not cover"
    assert g["push"].iloc[2] and pd.isna(g["home_cover"].iloc[2]), "winning by exactly the line is a push"
    assert g["home_cover"].iloc[3] == 1, "home underdog by 3 losing by 1 must cover"


def check_spread_sign_and_live_odds():
    def book(name, spread):
        return {"provider": {"name": name}, "spread": spread}
    items = [book("Caesars", -5.5), book("DraftKings", -5.0), book("Bet365", -5.5),
             book("Caesars (New Jersey) - Live Odds", 27.5), book("Opening", -1.0), book("Empty", None)]
    assert data.consensus_spread(items) == 5.5, "ESPN's -5.5 is a home favorite: +5.5 here, live/opening ignored"
    assert data.consensus_spread([book("X - Live Odds", 3.0)]) is None, "live odds alone are not a pre-game line"


def check_schedule_cleaning():
    base = {"season": 2027, "season_type": 2, "type_abbreviation": "STD", "status_type_name": "STATUS_FINAL",
            "status_type_completed": True, "status_period": 4, "game_date": "2026-12-01",
            "game_date_time": pd.Timestamp("2026-12-01 19:30", tz="America/New_York"),
            "home_abbreviation": "GS", "away_abbreviation": "UTAH", "home_score": 110, "away_score": 100}
    rows = [base, {**base, "status_type_name": "STATUS_SCHEDULED", "status_type_completed": False, "home_score": 0, "away_score": 0},
            {**base, "type_abbreviation": "CC"}, {**base, "home_abbreviation": "EAST"},
            {**base, "status_type_name": "STATUS_POSTPONED"}, {**base, "season_type": 3}]
    out = data.clean_schedule(pd.DataFrame([{**r, "game_id": i} for i, r in enumerate(rows)])).set_index("game_id")
    assert sorted(out.index) == ["0", "1"], f"only standings games survive, got {sorted(out.index)}"
    assert (out.at["0", "home_team"], out.at["0", "away_team"], out.at["0", "gametime"]) == ("GSW", "UTA", "19:30")
    assert pd.isna(out.at["1", "home_score"]), "ESPN's 0-0 for an unplayed game is not a result"


def _toy_season():
    sched = pd.DataFrame({
        "game_id": ["p", "a", "b", "c"], "season": [2026, 2027, 2027, 2027], "status_period": [4, 4, 5, 0],
        "gameday": pd.to_datetime(["2026-01-01", "2026-11-01", "2026-11-02", "2026-11-05"]),
        "home_team": ["BOS", "BOS", "NYK", "BOS"], "away_team": ["NYK", "NYK", "BOS", "NYK"],
    })
    box = pd.DataFrame([
        {"game_id": g, "team": t, "team_score": s, "field_goals_attempted": 90, "free_throws_attempted": 25,
         "offensive_rebounds": 11, "total_turnovers": 10, "turnovers": 10}
        for g, t, s in [("p", "BOS", 110), ("p", "NYK", 100), ("a", "BOS", 120), ("a", "NYK", 90), ("b", "BOS", 100), ("b", "NYK", 105)]
    ])
    return box, sched


def check_no_leakage():
    box, sched = _toy_season()
    before = features.build_team_game_features(box, sched).set_index(["game_id", "team"])
    changed = box.copy()
    changed.loc[changed["game_id"] == "b", "team_score"] += [40, 0]
    after = features.build_team_game_features(changed, sched).set_index(["game_id", "team"])
    for gid in ("a", "b"):
        assert before.loc[gid].equals(after.loc[gid]), f"game b's result leaked into game {gid}'s features"
    assert before.at[("c", "BOS"), "off_rating"] != after.at[("c", "BOS"), "off_rating"], "later games must see it"


def check_feature_math():
    box, sched = _toy_season()
    f = features.build_team_game_features(box, sched).set_index(["game_id", "team"])
    assert np.isclose(f.at[("a", "BOS"), "off_rating"], 110), "opening night = last season's rating (100 possessions here)"
    assert np.isclose(f.at[("c", "BOS"), "pace"], (7 * 100 + 100 + 100 * 48 / 53) / 9), "overtime is scaled to 48 minutes"
    assert list(f["b2b"].loc[["a", "b", "c"]]) == [0, 0, 1, 1, 0, 0], "only consecutive days are a back-to-back"


def check_best_of_seven():
    p = np.array([[0.5, 0.6], [0.6, 0.5]])  # evenly matched teams that each win 60% at home
    s = season_sim.series_matrix(p)
    assert np.isclose(season_sim.series_matrix(np.full((2, 2), 0.5))[0, 1], 0.5)
    assert 0.5 < s[0, 1] < 0.6, "home court alone is a small edge over a series"
    sure = season_sim.series_matrix(np.array([[0.5, 1.0], [0.0, 0.5]]))
    assert np.isclose(sure[0, 1], 1) and np.isclose(sure[1, 0], 0)


def check_playin_seeding():
    n, rng = 15, np.random.default_rng(0)
    score = np.tile(np.arange(60, 60 - n, -1.0), (2000, 1))
    home_always = season_sim.seed_conference(score, np.arange(n), np.ones((n, n)), rng)
    assert (home_always == np.arange(8)).all(), "if home teams always win, seeds follow the standings"
    road_always = season_sim.seed_conference(score, np.arange(n), np.zeros((n, n)), rng)
    # 8 wins at 7; 10 wins at 9; 10 wins at 7 for the last spot.
    assert (road_always == [0, 1, 2, 3, 4, 5, 7, 9]).all(), f"play-in path is wrong: {road_always[0]}"


def check_history_keeps_only_pregame_snapshots():
    today = dt.date(2026, 12, 22)
    def payload(date, final):
        return {"date": date, "games": [{"game_id": "G", "final": final, "spread_line": 3, "win_prob_home": 0.6}]}
    assert update_history({}, payload("2026-12-22", True), today) == {}, "finished games get no snapshot"
    assert update_history({}, payload("2027-01-15", False), today) == {}, "too far out to chart"
    twice = update_history(update_history({}, payload("2026-12-23", False), today), payload("2026-12-23", False), today)
    assert len(twice["G"]) == 1, "re-running the same day replaces that day's snapshot"


def check_current_game_day():
    reg = pd.DataFrame({"gameday": pd.to_datetime(["2026-12-23", "2026-12-25"])})
    assert web.current_game_day(reg, pd.Timestamp("2026-12-24")) == pd.Timestamp("2026-12-25"), "off day shows the next slate"
    assert web.current_game_day(reg, pd.Timestamp("2027-05-01")) == pd.Timestamp("2026-12-25"), "after the season, the last slate"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("check_"):
            fn()
            print(f"ok  {name}")
