"""Road to the Finals: Monte Carlo playoff and title odds, re-run as of each week of the season."""
from __future__ import annotations

import numpy as np
import pandas as pd

from nba_predictor import data, features, model

N_SIMS = 10_000
# Under half a game, so the noise only ever reorders teams that share a record —
# a stand-in for the NBA's real tiebreakers, which this doesn't model.
TIEBREAK_NOISE = 0.4
CONFS = {"East": data.EAST, "West": data.WEST}
HOME_GAMES = (True, True, False, False, True, False, True)  # 2-2-1-1-1, from the higher seed's side
FIRST_ROUND = ((0, 7), (3, 4), (1, 6), (2, 5))  # bracket order: 1v8 meets 4v5, 2v7 meets 3v6
ROUNDS = ("playoff", "semis", "conf_finals", "conf_title", "title")


def _team_positions(teams: pd.Series, idx: dict) -> np.ndarray:
    return teams.map(idx).to_numpy(dtype=np.int64)


def _matchup_matrix(models: model.Models, strength: pd.DataFrame) -> np.ndarray:
    """p[i, j] = P(team i beats team j with i at home), from frozen season stats and equal rest."""
    n = len(strength)
    home, away = np.repeat(np.arange(n), n), np.tile(np.arange(n), n)
    x = pd.DataFrame(0.0, index=range(n * n), columns=features.FEATURE_COLS)
    for stat in features.RATE_COLS:
        vals = strength[stat].to_numpy()
        x[f"home_{stat}"], x[f"away_{stat}"] = vals[home], vals[away]
    return models.win_model.predict_proba(x)[:, 1].reshape(n, n)


def series_matrix(p_home: np.ndarray) -> np.ndarray:
    """s[i, j] = P(i wins a best-of-7 against j with i holding home court)."""
    # Playing out all seven games gives the same winner as stopping at four wins.
    wins = np.zeros((8, *p_home.shape))
    wins[0] = 1
    for at_home in HOME_GAMES:
        p = p_home if at_home else 1 - p_home.T
        wins[1:] = wins[1:] * (1 - p) + wins[:-1] * p
        wins[0] *= 1 - p
    return wins[4:].sum(axis=0)


def _winner(a, b, p, rng):
    """Winner of a vs b per simulation, where p[a, b] is a's chance."""
    return np.where(rng.random(len(a)) < p[a, b], a, b)


def seed_conference(score: np.ndarray, conf_teams: np.ndarray, p_home: np.ndarray, rng) -> np.ndarray:
    """(n_sims, 8) team indices; column k is seed k+1. Top six by record, then the play-in."""
    order = conf_teams[np.argsort(-score[:, conf_teams], axis=1)[:, :10]]
    s7, s8, s9, s10 = order[:, 6], order[:, 7], order[:, 8], order[:, 9]
    seed7 = _winner(s7, s8, p_home, rng)
    loser = np.where(seed7 == s7, s8, s7)
    seed8 = _winner(loser, _winner(s9, s10, p_home, rng), p_home, rng)
    return np.column_stack([order[:, :6], seed7, seed8])


def _play_conference(seeds: np.ndarray, p_series: np.ndarray, rng) -> dict:
    """Play one conference's fixed bracket; returns who reached each round, per sim."""
    n_sims = len(seeds)
    rows = np.arange(n_sims)
    alive = [_play(seeds, np.full(n_sims, hi), np.full(n_sims, lo), p_series, rng, rows) for hi, lo in FIRST_ROUND]
    finalists = [_play(seeds, alive[k], alive[k + 1], p_series, rng, rows) for k in (0, 2)]
    champ = _play(seeds, *finalists, p_series, rng, rows)
    return {
        "semis": seeds[rows[:, None], np.column_stack(alive)],
        "conf_finals": seeds[rows[:, None], np.column_stack(finalists)],
        "champion": seeds[rows, champ],
    }


def _play(seeds, a, b, p_series, rng, rows) -> np.ndarray:
    """Seed columns a vs b; the better seed has home court. Returns the winning seed column."""
    hi, lo = np.minimum(a, b), np.maximum(a, b)
    return np.where(rng.random(len(rows)) < p_series[seeds[rows, hi], seeds[rows, lo]], hi, lo)


def _simulate_checkpoint(models, box, schedules, teams, season, day, n_sims, rng) -> dict:
    """Simulate the rest of the season from what was known entering `day` (None = now)."""
    if day is not None:
        known = set(schedules.loc[schedules["gameday"] < day, "game_id"])
        box = box[box["game_id"].isin(known)]
    team_games = features.build_team_game_features(box, schedules)
    games = features.build_game_features(team_games, schedules)
    reg = games[games["season"] == season]

    idx = {t: i for i, t in enumerate(teams)}
    n = len(teams)

    played_mask = reg["home_score"].notna()
    if day is not None:
        played_mask &= reg["gameday"] < day
    played, remaining = reg[played_mask], reg[~played_mask]

    base_wins = np.zeros(n)
    home_won = (played["home_score"] > played["away_score"]).to_numpy()
    np.add.at(base_wins, _team_positions(played["home_team"], idx), home_won)
    np.add.at(base_wins, _team_positions(played["away_team"], idx), ~home_won)

    x = remaining[features.FEATURE_COLS]
    if x.isna().to_numpy().any():
        raise ValueError(f"Missing features for remaining games: {remaining.loc[x.isna().any(axis=1), 'game_id'].tolist()}")
    p_remaining = models.win_model.predict_proba(x)[:, 1] if len(remaining) else np.array([])

    rem_home = _team_positions(remaining["home_team"], idx)
    rem_away = _team_positions(remaining["away_team"], idx)
    home_onehot = np.eye(n, dtype=np.float32)[rem_home]
    away_onehot = np.eye(n, dtype=np.float32)[rem_away]
    home_wins = (rng.random((n_sims, len(remaining)), dtype=np.float32) < p_remaining).astype(np.float32)
    wins = base_wins + home_wins @ home_onehot + (1 - home_wins) @ away_onehot

    strength = team_games[team_games["season"] == season].groupby("team").tail(1).set_index("team").loc[teams]
    p_home = _matchup_matrix(models, strength)
    p_series = series_matrix(p_home)

    score = wins + rng.random(wins.shape) * TIEBREAK_NOISE
    seeds_by_conf, brackets = {}, {}
    for conf, members in CONFS.items():
        conf_teams = np.array([idx[t] for t in teams if t in members])
        seeds_by_conf[conf] = seed_conference(score, conf_teams, p_home, rng)
        brackets[conf] = _play_conference(seeds_by_conf[conf], p_series, rng)

    # The Finals give home court to the better record, whatever the seeds.
    east, west = brackets["East"]["champion"], brackets["West"]["champion"]
    rows = np.arange(n_sims)
    east_hosts = score[rows, east] > score[rows, west]
    host, visitor = np.where(east_hosts, east, west), np.where(east_hosts, west, east)
    champion = _winner(host, visitor, p_series, rng)

    def share(*arrays) -> np.ndarray:
        return np.bincount(np.concatenate([a.ravel() for a in arrays]), minlength=n) / n_sims

    seed_prob = np.column_stack([share(*(s[:, k] for s in seeds_by_conf.values())) for k in range(8)])

    # Remaining strength of schedule: mean net rating of the opponents still to play.
    net = (strength["off_rating"] - strength["def_rating"]).to_numpy()
    opp_total, opp_count = np.zeros(n), np.zeros(n)
    np.add.at(opp_total, rem_home, net[rem_away])
    np.add.at(opp_total, rem_away, net[rem_home])
    np.add.at(opp_count, rem_home, 1)
    np.add.at(opp_count, rem_away, 1)
    sos = pd.Series(np.where(opp_count > 0, opp_total / np.maximum(opp_count, 1), np.nan), index=teams)

    return {
        "playoff": share(*seeds_by_conf.values()),
        "semis": share(*(b["semis"] for b in brackets.values())),
        "conf_finals": share(*(b["conf_finals"] for b in brackets.values())),
        "conf_title": share(east, west),
        "title": share(champion),
        "proj_wins": wins.mean(axis=0),
        "sos_rank": sos.rank(ascending=False, method="min"),
        "seed_prob": seed_prob,
        "p_home": p_home,
        "p_series": p_series,
    }


def _records(reg: pd.DataFrame, teams: list[str]) -> dict:
    final = reg[reg["home_score"].notna()]
    home_won = final["home_score"] > final["away_score"]
    winners = final["home_team"].where(home_won, final["away_team"]).value_counts()
    losers = final["away_team"].where(home_won, final["home_team"]).value_counts()
    return {t: f"{winners.get(t, 0)}-{losers.get(t, 0)}" for t in teams}


def finals_race(models, box, schedules, season, today, n_sims=N_SIMS) -> tuple[dict, dict]:
    """Odds for every team at each checkpoint (opening night, every Monday since, and
    'Now'), plus the latest checkpoint's detail."""
    reg = schedules[schedules["season"] == season]
    opening = reg["gameday"].min()
    mondays = pd.date_range(opening + pd.Timedelta(days=1), min(today, reg["gameday"].max()), freq="W-MON")
    checkpoints = [(f"{d:%b} {d.day}", d) for d in [opening, *mondays]] + [("Now", None)]

    teams = sorted(data.EAST | data.WEST)
    results = []
    for i, (label, day) in enumerate(checkpoints):
        rng = np.random.default_rng(season * 100 + i)
        results.append(_simulate_checkpoint(models, box, schedules, teams, season, day, n_sims, rng))
        top = int(results[-1]["title"].argmax())
        print(f"  {label:>6}: favorite {teams[top]} ({results[-1]['title'][top]:.1%})")

    latest, records = results[-1], _records(reg, teams)
    out = {}
    for i, t in enumerate(teams):
        sos_rank = latest["sos_rank"][t]
        out[t] = {
            "title": [round(float(r["title"][i]), 4) for r in results],
            "playoff": [round(float(r["playoff"][i]), 4) for r in results],
            "record": records[t],
            "proj_wins": round(float(latest["proj_wins"][i]), 1),
            "sos_remaining_rank": None if pd.isna(sos_rank) else int(sos_rank),
        }
    race = {"checkpoints": [label for label, _ in checkpoints], "n_sims": n_sims, "teams": out}
    return race, {**latest, "records": records, "teams": teams, "n_sims": n_sims}


def project_bracket(latest: dict) -> dict:
    """The single likeliest path: seeds by projected wins, then the model's favorite wins
    every play-in game and series. Per-round odds come from the full simulation."""
    teams, proj_wins = latest["teams"], latest["proj_wins"]
    p_home, p_series = latest["p_home"], latest["p_series"]

    def matchup(home: int, away: int, p: np.ndarray, seed_of: dict) -> dict:
        prob = float(p[home, away])
        return {
            "home": teams[home], "away": teams[away],
            "home_seed": seed_of[home], "away_seed": seed_of[away],
            "p_home": round(prob, 4),
            "winner": teams[home] if prob >= 0.5 else teams[away],
        }

    idx = {t: i for i, t in enumerate(teams)}
    conferences, champs = {}, {}
    for conf, members in CONFS.items():
        order = sorted((idx[t] for t in members), key=lambda t: -proj_wins[t])[:10]
        standing = {t: k + 1 for k, t in enumerate(order)}

        first = matchup(order[6], order[7], p_home, standing)
        elimination = matchup(order[8], order[9], p_home, standing)
        seed7 = idx[first["winner"]]
        loser = order[7] if seed7 == order[6] else order[6]
        last = matchup(loser, idx[elimination["winner"]], p_home, standing)
        seeded = [*order[:6], seed7, idx[last["winner"]]]
        seed_of = {t: k + 1 for k, t in enumerate(seeded)}

        def play(a: int, b: int) -> dict:
            hi, lo = sorted((a, b), key=seed_of.get)
            return matchup(hi, lo, p_series, seed_of)

        r1 = [play(seeded[hi], seeded[lo]) for hi, lo in FIRST_ROUND]
        r2 = [play(idx[r1[k]["winner"]], idx[r1[k + 1]["winner"]]) for k in (0, 2)]
        final = play(idx[r2[0]["winner"]], idx[r2[1]["winner"]])
        champs[conf] = idx[final["winner"]]
        conferences[conf] = {
            "seeds": [{"seed": k + 1, "team": teams[t]} for k, t in enumerate(seeded)],
            "play_in": [
                {"name": "7 vs 8", "game": first}, {"name": "9 vs 10", "game": elimination},
                {"name": "For the 8 seed", "game": last},
            ],
            "rounds": [r1, r2, [final]],
        }

    host, visitor = sorted(champs.values(), key=lambda t: -proj_wins[t])
    p_host = float(p_series[host, visitor])
    p_east = p_host if host == champs["East"] else 1 - p_host
    east, west = teams[champs["East"]], teams[champs["West"]]

    odds = {
        t: {
            "conf": "East" if t in data.EAST else "West",
            "record": latest["records"][t],
            "proj_wins": round(float(proj_wins[i]), 1),
            "seed_probs": [round(float(p), 4) for p in latest["seed_prob"][i]],
            **{k: round(float(latest[k][i]), 4) for k in ROUNDS},
        }
        for i, t in enumerate(teams)
    }
    return {
        "n_sims": latest["n_sims"],
        "conferences": conferences,
        "finals": {"east": east, "west": west, "p_east": round(p_east, 4), "winner": east if p_east >= 0.5 else west},
        "odds": odds,
    }
