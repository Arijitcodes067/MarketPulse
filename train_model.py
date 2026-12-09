import hashlib
import json
import os
from pathlib import Path

import numpy as np
import pandas as pd
import requests
import tensorflow as tf
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from sklearn.preprocessing import StandardScaler

SYMBOLS = ("IBM", "MSFT", "AAPL", "AMZN", "JPM", "XOM", "JNJ", "SPY")
ROOT = Path(__file__).resolve().parent

def weekly_prices(symbol):
    cache = os.environ.get("MARKET_TRAINING_CACHE")
    if cache:
        payload = json.loads((Path(cache) / f"{symbol}.json").read_text())
    else:
        key = os.environ.get("ALPHA_VANTAGE_API_KEY")
        if not key:
            raise RuntimeError("Set ALPHA_VANTAGE_API_KEY to train across multiple tickers.")
        try:
            response = requests.get("https://www.alphavantage.co/query", params={
                "function": "TIME_SERIES_WEEKLY_ADJUSTED", "symbol": symbol, "apikey": key,
            }, timeout=25)
            payload = response.json() if response.ok else {}
        except requests.RequestException:
            raise RuntimeError(f"Could not fetch {symbol}.") from None
    if "Weekly Adjusted Time Series" not in payload:
        raise RuntimeError(f"No weekly data returned for {symbol}. Check provider access and quota.")
    rows = pd.DataFrame.from_dict(payload["Weekly Adjusted Time Series"], orient="index")
    index = pd.to_datetime(rows.index)
    current = pd.Timestamp.now(tz="America/New_York").tz_localize(None).normalize()
    current -= pd.Timedelta(days=current.day_of_week)
    prices = pd.DataFrame({
        "close": pd.to_numeric(rows["5. adjusted close"], errors="coerce").to_numpy(),
        "volume": pd.to_numeric(rows["6. volume"], errors="coerce").to_numpy(),
    }, index=index)
    return prices.loc[(index < current) & prices["close"].gt(0) & prices["volume"].gt(0)].sort_index()

def features(prices):
    close, volume = prices["close"], prices["volume"]
    returns = close.pct_change()
    frame = pd.DataFrame({
        "return_1w": returns,
        "return_previous_week": returns.shift(1),
        "momentum_4w": close.pct_change(4),
        "momentum_12w": close.pct_change(12),
        "volatility_8w": returns.rolling(8).std(),
        "mean_return_8w": returns.rolling(8).mean(),
        "relative_volume_8w": volume / volume.rolling(8).mean() - 1,
    })
    monday = prices.index.to_series() - pd.to_timedelta(prices.index.day_of_week, unit="D")
    consecutive = (monday - monday.shift(12)).dt.days.eq(84)
    frame.loc[~consecutive] = np.nan
    return frame

def data_for(symbol):
    prices = weekly_prices(symbol)
    frame = features(prices)
    weeks = prices.index.to_series() - pd.to_timedelta(prices.index.day_of_week, unit="D")
    next_is_consecutive = (weeks.shift(-1) - weeks).dt.days.eq(7)
    target = prices["close"].pct_change().shift(-1).mul(100).where(next_is_consecutive)
    return frame, frame.assign(symbol=symbol, target=target, target_date=prices.index.to_series().shift(-1)).dropna()

def metric(actual, prediction):
    return {
        "mae": round(float(mean_absolute_error(actual, prediction)), 5),
        "rmse": round(float(root_mean_squared_error(actual, prediction)), 5),
    }

def main():
    tf.keras.utils.set_random_seed(42)
    samples = {symbol: data_for(symbol) for symbol in SYMBOLS}
    data = pd.concat([part[1] for part in samples.values()]).sort_values(["target_date", "symbol"])
    columns = samples["IBM"][0].columns.tolist()
    train = data[data.target_date < "2018-01-01"]
    validation = data[(data.target_date >= "2018-01-01") & (data.target_date < "2020-01-01")]
    calibration = data[(data.target_date >= "2020-01-01") & (data.target_date < "2021-08-01")]
    test = data[data.target_date >= "2021-08-01"]

    scaler = StandardScaler().fit(train[columns])

    def inputs(part):
        return scaler.transform(part[columns]).astype("float32")

    network = tf.keras.Sequential([
        tf.keras.Input(shape=(len(columns),)),
        tf.keras.layers.Dense(16, activation="relu", kernel_regularizer=tf.keras.regularizers.l2(0.04)),
        tf.keras.layers.Dense(8, activation="relu", kernel_regularizer=tf.keras.regularizers.l2(0.04)),
        tf.keras.layers.Dense(1),
    ])
    network.compile(optimizer=tf.keras.optimizers.Adam(learning_rate=0.001), loss="mae")
    network.fit(inputs(train), train.target.to_numpy(), validation_data=(inputs(validation), validation.target.to_numpy()),
                epochs=65, batch_size=128, shuffle=True, verbose=0,
                callbacks=[tf.keras.callbacks.EarlyStopping(patience=8, restore_best_weights=True)])

    prediction = network(inputs(validation), training=False).numpy().ravel()
    weights = np.linspace(0, 1, 11)
    multiplier = float(min(weights, key=lambda weight: mean_absolute_error(validation.target, prediction * weight)))
    last = network.layers[-1]
    last.set_weights([value * multiplier for value in last.get_weights()])

    test_prediction = network(inputs(test), training=False).numpy().ravel()
    ridge = Ridge(alpha=10).fit(inputs(train), train.target)
    residuals = np.abs(calibration.target.to_numpy() - network(inputs(calibration), training=False).numpy().ravel())
    half_width = float(np.quantile(residuals, 0.90, method="higher"))
    observed_coverage = float(np.mean(np.abs(test.target.to_numpy() - test_prediction) <= half_width))
    metrics = {
        "selected_model": metric(test.target, test_prediction),
        "zero_change": metric(test.target, np.zeros(len(test))),
        "ridge": metric(test.target, ridge.predict(inputs(test))),
    }
    per_symbol = {
        symbol: {"count": int((test.symbol == symbol).sum()),
                 "model": metric(test.loc[test.symbol == symbol, "target"], test_prediction[test.symbol == symbol]),
                 "zero": metric(test.loc[test.symbol == symbol, "target"], np.zeros((test.symbol == symbol).sum()))}
        for symbol in SYMBOLS
    }
    current_ibm = samples["IBM"][0].dropna().iloc[[-1]]
    artifact = {
        "symbols": list(SYMBOLS), "features": columns,
        "mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist(),
        "layers": [{"weights": layer.get_weights()[0].tolist(), "bias": layer.get_weights()[1].tolist()} for layer in network.layers],
        "trained_through": train.target_date.max().strftime("%Y-%m-%d"),
        "test_start": test.target_date.min().strftime("%Y-%m-%d"),
        "test_end": test.target_date.max().strftime("%Y-%m-%d"),
        "test_count": len(test),
        "multiplier": multiplier, "range_half_width": round(half_width, 5),
        "range_test_coverage": round(observed_coverage, 5), "metrics": metrics, "per_symbol": per_symbol,
        "verification": {"raw_features": current_ibm.iloc[0].tolist(),
                         "forecast_pct": float(network(scaler.transform(current_ibm).astype("float32"), training=False).numpy().item())},
    }
    artifact["version"] = hashlib.sha256(json.dumps(artifact, sort_keys=True).encode()).hexdigest()[:16]
    print(json.dumps({key: artifact[key] for key in ("version", "test_count", "multiplier", "metrics", "range_test_coverage", "per_symbol")}, indent=2))
    (ROOT / "lib" / "panel-model.json").write_text(json.dumps(artifact, indent=2) + "\n")

if __name__ == "__main__":
    main()
