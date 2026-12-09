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

## Dashboard

The Vercel dashboard presents the notebook's saved holdout results and lets readers compare models and date ranges. To update the dashboard data, run the notebook from the project directory so its final cell writes `dashboard/data.json`. To preview the dashboard locally, run `python -m http.server 8000 --directory dashboard` and open `http://localhost:8000`.

## What the results mean

MAE and RMSE are reported in percentage points. Lower is better. The test period moves as new weekly data becomes available, so reruns can produce different results. The experiment evaluates forecasting error for one stock and excludes trading costs. It does not test a trading strategy.

[Alpha Vantage Weekly Adjusted Time Series API](https://www.alphavantage.co/documentation/#weeklyadj)
