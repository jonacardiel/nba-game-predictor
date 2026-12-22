"""Print win probability / ATS predictions for one game day.

Usage:
    python predict.py --date 2026-12-25
"""
from __future__ import annotations

import argparse
import datetime as dt

from nba_predictor import data, model, report
from nba_predictor.predict_core import load_games, predict_day, season_of


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--date", type=dt.date.fromisoformat, default=data.today_et().date(), help="YYYY-MM-DD (default: today)")
    args = parser.parse_args()

    models = model.Models.load()
    _, games = load_games(season_of(args.date))
    target = predict_day(models, games, args.date)

    table = report.format_predictions_table(target, str(args.date))
    print(table)

    out_path = report.OUTPUT_DIR / f"predictions_{args.date}.csv"
    cols = [
        "away_team", "home_team", "win_prob_home", "pred_margin_home",
        "spread_line", "ats_pick", "covers_by", "ats_cover_prob_home",
    ]
    target[cols].to_csv(out_path, index=False)
    print(f"\nSaved to {out_path}")


if __name__ == "__main__":
    main()
