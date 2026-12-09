# MarketPulse

Can a neural network predict IBM's next weekly return more accurately than a forecast of zero change? This project tests that question on historical data using a chronological holdout.

[Open the MarketPulse dashboard](https://stock-market-forecast-five.vercel.app)

## What the notebook does

1. Calls the Alpha Vantage REST API and parses weekly adjusted prices and volume from JSON.
2. Uses pandas to clean the time series and create features for momentum, volatility, and relative volume.
3. Builds a TensorFlow regression model with early stopping and compares it with a zero-change forecast, a trailing mean, and ridge regression.
4. Measures error on later dates held out from model fitting and plots actual versus predicted returns.

## Run it

Use Python 3.12. In the project folder, create an environment and install the dependencies.

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Open `stock_market_forecast.ipynb` in VS Code or JupyterLab, choose the `.venv` Python interpreter as the kernel, and run all cells. The IBM example uses the public demo key and needs an internet connection. For another ticker, set `STOCK_SYMBOL` and `ALPHA_VANTAGE_API_KEY` in your environment before starting the notebook. API access depends on your plan.

## Results

The saved run used 1,413 completed weekly observations. The test period covered 280 weeks from July 30, 2021 through December 4, 2026.

| Model | MAE (pp) | RMSE (pp) |
| --- | ---: | ---: |
| TensorFlow | 2.979 | 4.215 |
| Ridge regression | 3.000 | 4.294 |
| Zero change | 3.003 | 4.324 |
| Trailing mean | 3.293 | 4.673 |

TensorFlow beat the zero-change forecast by 0.024 percentage points of MAE in this run. The small difference warrants testing across other periods and stocks.

## Original IBM notebook

The executed notebook above is the initial one-stock experiment. Its charts remain on the dashboard as an historical comparison.

## Current forecasting model

Train with `ALPHA_VANTAGE_API_KEY` set in your environment and run `python train_model.py`. The script fetches weekly data for IBM, MSFT, AAPL, AMZN, JPM, XOM, JNJ, and SPY. It saves the TensorFlow weights and training scaler to `lib/panel-model.json`.

The model uses chronological splits shared across all tickers. It fits with pre-2018 data, selects settings using 2018–2019, and sets the historical-error range using 2020 through July 2021. The later test contains 2,232 ticker-weeks. TensorFlow MAE was 2.679 percentage points, compared with 2.696 for zero change and 2.685 for ridge. The range covered 94.7% of recorded returns in that historical test. Accuracy for tickers outside the training evaluation remains unverified.

## Experimental direction models

Logistic regression, Random Forest, and XGBoost estimate the probability of a positive weekly return. They use the same date-based train, validation, and test windows across all classifiers. Model settings and feature variants are selected on validation AUC. For the saved run, that selected price and volume for all three classifiers. The training script also evaluates the RSI feature variants.

The dashboard keeps the direction experiment separate from the MLP return forecast. Random Forest had the highest historical AUC at 0.529 across 2,232 held-out ticker-weeks. All three had lower accuracy than always predicting up. These results warrant caution when interpreting displayed probabilities.

To reproduce the direction experiment after installing the requirements, provide a weekly JSON Lines file with the seven price and volume features, RSI fields, and next-week labels used by the script.

```bash
python train_direction_models.py /path/to/weekly_prices_rsi.jsonl --export lib/direction-models.json
```

## Dashboard

Search by company name or enter a provider ticker directly. MarketPulse calls Alpha Vantage and saves the latest reported close and completed weekly observations in Supabase Postgres. It then calculates the latest features and serves the TensorFlow model’s forecast for the next week after the most recent completed input week.

Vercel runs the current model’s forward pass in JavaScript. Save companies to a watchlist stored in your browser. Compare adjusted returns with SPY over 4, 13, or 52 matched weeks and inspect relative performance, drawdown, and volatility. Returns use each listing's own currency.

The dashboard shows 14-week Wilder RSI and flags the inclusive 63–70 watch band separately from readings above 70. News sentiment is available on demand when Alpha Vantage supplies ticker-level headlines. Apple can show a labelled provider demo sample if the account cannot access the news endpoint. These indicators are displayed alongside the forecast. The trained model still uses price and volume features.

The scorecard groups completed published forecasts by model version and compares their MAE with zero change. Only forecasts saved before the final recorded trading session are scored.

IBM and SPY refresh through a daily Vercel cron and on demand when the saved data is older than 12 hours. Other tickers refresh on demand. SQL preserves the originally issued forecast per symbol, target week, and model version. Once the target week has ended and the corresponding observation is available, the dashboard can display the realized return. Search results are saved for reuse. Daily request limits and a cooldown help protect the provider quota.

Provider updates are periodic. Reported prices may be delayed, and access depends on the ticker and API plan. The model uses completed weeks only. The dashboard shows the date of the latest reported price, the forecast week, and the time the provider was checked.

### Deploy the dashboard

1. Run `sql/schema.sql` in a Supabase project.
2. In Vercel, set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ALPHA_VANTAGE_API_KEY`, and `CRON_SECRET` for Production. Store keys as secrets. The IBM demo can use the public demo key when no Alpha Vantage key is set. Company search and other tickers require a project key.
3. Deploy the repository to Vercel. The included configuration serves `dashboard/` and schedules the daily refresh. The routes in `api/` handle lookup, search, and scheduled refresh.

Rerun the notebook from the project directory to regenerate the historical snapshot and model artifact. Use IBM to reproduce the public dashboard’s training run.

## What the results mean

MAE and RMSE are reported in percentage points. Lower is better. The test period moves as new weekly data becomes available, so reruns can produce different results. The experiment evaluates forecasting error for one stock and excludes trading costs. It does not test a trading strategy.

[Alpha Vantage Weekly Adjusted Time Series API](https://www.alphavantage.co/documentation/#weeklyadj)
