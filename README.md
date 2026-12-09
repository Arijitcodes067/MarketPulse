# MarketPulse

MarketPulse is a stock research dashboard for comparing weekly performance against SPY, tracking published forecasts, and exploring how different models estimate the next week's return and direction. It pulls market data from Alpha Vantage, stores observations and forecasts in Supabase Postgres, and runs on Vercel.

[Open the dashboard](https://stock-market-forecast-five.vercel.app/)

## What you can do

- **Look up a company** by name or ticker and save it to a watchlist in your browser. The dashboard shows the latest reported close and when the provider was checked.
- **Compare with SPY** over 4, 13, or 52 matched weeks. See adjusted returns, relative performance, maximum drawdown, and annualized volatility. Returns are in each listing's currency.
- **Check momentum and news.** The dashboard shows 14-week Wilder RSI and flags the inclusive 63–70 watch band. Ticker-specific news sentiment requires Alpha Vantage Premium. AAPL can display a labelled provider demo sample.
- **See the weekly forecast and its track record.** View the estimated return, a range based on historical errors, and a scorecard for published forecasts after their outcomes are known.
- **Compare experimental direction models.** Logistic regression, Random Forest, and XGBoost estimate the probability of a positive weekly return. The results appear separately at the bottom of the dashboard.

## Model results

The regression and classification tests used 2,232 held-out ticker-weeks across AAPL, AMZN, IBM, JNJ, JPM, MSFT, XOM, and SPY. The test period ran from August 6, 2021 through December 4, 2026. Training and model selection used earlier dates.

### Weekly return regression

The production model is a multilayer perceptron (MLP) with two hidden layers of 16 and 8 ReLU units. It is trained with TensorFlow and takes seven features derived from completed weekly price and volume data.

| Method | MAE | RMSE |
| --- | ---: | ---: |
| Neural network (MLP) | 2.679 pp | 3.669 pp |
| Ridge regression | 2.685 pp | 3.665 pp |
| Zero-change forecast | 2.696 pp | 3.682 pp |

The MLP slightly improved MAE over zero change. Ridge had slightly lower RMSE. A range calibrated on earlier errors covered 94.7% of the returns in the historical test. Coverage on future observations and other tickers can differ.

### Weekly direction classification

The classifiers predict whether the next weekly return is positive. Candidate models were evaluated with and without RSI features. Validation AUC selected price and volume inputs for the three versions shown on the dashboard.

| Method | Accuracy | ROC AUC |
| --- | ---: | ---: |
| Logistic regression | 55.2% | 0.499 |
| Random Forest | 54.7% | 0.529 |
| XGBoost | 54.6% | 0.520 |
| Always-up baseline | 55.3% | 0.500 |

Random Forest ranked positive weeks best in this test, but the advantage over chance was small. Every classifier was below the always-up baseline on accuracy. The results measure historical prediction performance and do not establish trading profitability.

## How data flows through the app

1. Vercel API routes fetch weekly adjusted prices and volume through the Alpha Vantage REST API. IBM and SPY are checked daily and can refresh on demand. Other tickers refresh on demand. Cached data and request limits help manage the provider quota.
2. Supabase Postgres stores weekly observations, lookup results, and return forecasts. Each published return forecast is preserved by ticker, target week, and model version. The scorecard only includes forecasts saved before the final recorded trading session of the target week.
3. Python, pandas, TensorFlow, and scikit-learn prepare data and train the models. XGBoost provides the boosted classifier. The Vercel functions run inference in JavaScript using the exported model parameters. RSI and news sentiment are displayed separately from the production model inputs.

Prices may be delayed. Market data coverage depends on the ticker and provider plan.

## Run and reproduce the experiments

Use Python 3.12 in the repository folder.

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

- Open [the original IBM notebook](stock_market_forecast.ipynb) in VS Code or JupyterLab with the `.venv` kernel. The IBM example uses the public demo key. Its 280-week holdout remains on the dashboard as the original single-stock experiment.
- Set `ALPHA_VANTAGE_API_KEY` in your environment and run `python train_model.py` to refit the multi-ticker MLP and export `lib/panel-model.json`.
- Run the direction experiment with a prepared JSON Lines dataset containing weekly features, RSI fields, and next-week labels. The raw training dataset is supplied separately from the repository.

```bash
python train_direction_models.py /path/to/weekly_prices_rsi.jsonl --export lib/direction-models.json
```

## Deploy

1. Run [the SQL schema](sql/schema.sql) in a Supabase project.
2. Import the repo into Vercel. Add `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ALPHA_VANTAGE_API_KEY`, and `CRON_SECRET` to the production environment. Store secret values in Vercel.
3. Deploy. [Vercel configuration](vercel.json) serves `dashboard/` and configures the daily refresh. The `api/` directory handles ticker search, market data, comparisons, news, and refreshes.

[Alpha Vantage API documentation](https://www.alphavantage.co/documentation/)
