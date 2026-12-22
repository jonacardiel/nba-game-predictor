# NBA Game Predictor

**Live site:** https://jonacardiel.github.io/nba-game-predictor/

Predicts NBA game winners and against-the-spread (ATS) picks with simple regression models trained on 10 seasons of box scores. A GitHub Action re-runs it every day and publishes the new predictions to a static site. It's the basketball sibling of [nfl-game-predictor](https://github.com/jonacardiel/nfl-game-predictor).

## How it works

**Features** (all computed only from games finished before the one being predicted):

- Offensive rating: points scored per 100 possessions, season to date
- Defensive rating: points allowed per 100 possessions
- Pace: possessions per 48 minutes, adjusted for overtime
- Rest days since each team's last game (capped at 7)
- Whether each team is on the second night of a back-to-back

Possessions are estimated from the box score: `FGA - OREB + TOV + 0.44 x FTA`. Early-season stats blend toward last year's, so opening night isn't blind.

**Models** (scikit-learn):

| Model | Type | Predicts |
|---|---|---|
| Win model | Logistic regression | Home team win probability |
| ATS model | Logistic regression | Home team cover probability (spread included as a feature) |
| Margin model | Linear regression | Point margin, compared with the market spread to make the ATS pick |

Trained on **11,979 regular-season games**, 2016-17 through 2025-26. In the code, a season is named by the year it ends in, so 2027 means 2026-27.

**What it can't see:** injuries, rest nights for stars, and trades. In the NBA one missing player can move a line by several points, so this is the model's biggest blind spot.

### Road to the Finals and the playoff bracket

[`season_sim.py`](nba_predictor/season_sim.py) plays out the rest of the season 10,000 times:

1. Freeze every team's stats at what was known on a given date.
2. Play every remaining game against its real opponent with the win model.
3. Seed each conference by record: the top six are in, and 7-10 go through the play-in. Ties on record are a coin flip.
4. Play the bracket as best-of-7 series with 2-2-1-1-1 home court. The better record hosts the Finals.

Repeating that for every week of the season draws the title race chart. It assumes teams stay as good as they are today, so the favorites' odds run a little high.

## Results

Walk-forward backtest: each season is scored by a model trained only on earlier seasons.

| Season | Win accuracy | ATS accuracy |
|---|---|---|
| 2019-20 | 65.1% | 51.9% |
| 2020-21 | 61.9% | 50.3% |
| 2021-22 | 64.9% | 47.4% |
| 2022-23 | 64.0% | 49.7% |
| 2023-24 | 65.2% | 49.5% |
| 2024-25 | 65.9% | 50.9% |
| 2025-26 | 68.4% | 48.9% |

The model picks winners 62–68% of the time. **Against the spread it's a coin flip (47–52%)**, and that's the expected result: the betting line already includes nearly everything these features know, plus injuries.

![Walk-forward backtest accuracy by season](output/backtest_by_season.png)

![Win model coefficients](output/win_coefficients.png)

## Data

Everything is free and needs no API key.

- **Schedules and team box scores:** [sportsdataverse](https://github.com/sportsdataverse/sportsdataverse-data) parquet releases
- **Point spreads:** ESPN's public odds endpoint, one request per game. It is undocumented and could change. Lines are the median across sportsbooks, stored in `data/spreads.csv` so daily runs only fetch what's new.

## Repo structure

```
nba_predictor/          Core package
  data.py                 downloads, cleanup, caching, spreads
  features.py             ratings / pace / rest feature engineering
  labels.py               win / margin / ATS-cover targets
  model.py                fit / evaluate / save / load the 3 models
  predict_core.py         shared prediction logic (used by predict.py and export_web.py)
  season_sim.py           Monte Carlo season, play-in and playoff simulation
  web.py                  current-day detection + live season scorecard
  report.py               matplotlib plots + console table
train.py                Trains on the last 10 completed seasons, backtests, saves artifacts
predict.py              CLI: predictions for one day
export_web.py           Writes docs/data/*.json for the website
scripts/fetch_logos.py  One-time logo download
tests/check_core.py     Rule checks, run before every daily update
docs/                   The static site (GitHub Pages)
.github/workflows/      predict.yml (daily) and train.yml (manual)
```

## Running it locally

```bash
python -m venv .venv
.venv\Scripts\activate       # Windows; `source .venv/bin/activate` on macOS/Linux
pip install -r requirements.txt

python predict.py --date 2026-12-25          # prints a prediction table
python export_web.py                         # refreshes docs/data/
python -m http.server --directory docs       # then open http://localhost:8000
python train.py                              # retrain (once a season is enough)
```

## Automation

- **`predict.yml`** runs daily at 16:00 UTC. Sportsbooks post NBA lines about a day ahead, so later games show no spread until then.
- **`train.yml`** is manual only, so a scheduled job can never swap the live model.
- GitHub turns off scheduled workflows after 60 days without repo activity. Re-enable from the Actions tab if that happens in the offseason.

---

*Educational project, not affiliated with the NBA. Team names and logos are used for identification only. Not betting advice.*
