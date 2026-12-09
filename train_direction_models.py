"""Compare next-week direction classifiers on a common chronological test set."""

import argparse
import base64
import gzip
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, balanced_accuracy_score, brier_score_loss, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier

PRICE = [
    "return_1w", "return_previous_week", "momentum_4w", "momentum_12w",
    "volatility_8w", "mean_return_8w", "relative_volume_8w",
]
RSI = ["rsi_14w", "rsi_in_63_70", "rsi_entered_63_70", "rsi_above_70"]
TARGET = "up_next_week"


def candidates():
    return {
        "Logistic regression": [
            make_pipeline(StandardScaler(), LogisticRegression(C=c, max_iter=500))
            for c in [0.01, 0.1, 1]
        ],
        "Random Forest": [
            RandomForestClassifier(
                n_estimators=250, max_depth=depth, min_samples_leaf=leaf, random_state=42, n_jobs=2
            )
            for depth, leaf in [(3, 50), (5, 40), (8, 30)]
        ],
        "XGBoost": [
            XGBClassifier(
                n_estimators=estimators, max_depth=depth, learning_rate=0.035,
                min_child_weight=20, subsample=0.8, colsample_bytree=0.85,
                objective="binary:logistic", eval_metric="logloss", n_jobs=2, random_state=42,
            )
            for estimators, depth in [(75, 2), (125, 2), (125, 3)]
        ],
    }


def row(name, features, y, probability):
    predicted = probability >= 0.5
    return {
        "model": name,
        "features": features,
        "accuracy": accuracy_score(y, predicted),
        "balanced_acc": balanced_accuracy_score(y, predicted),
        "roc_auc": roc_auc_score(y, probability),
        "brier": brier_score_loss(y, probability),
    }


def serialize_model(model):
    if isinstance(model, RandomForestClassifier):
        forest = []
        for estimator in model.estimators_:
            tree = estimator.tree_
            probability = tree.value[:, 0, 1] / tree.value[:, 0].sum(axis=1)
            forest.append([
                tree.children_left.tolist(), tree.children_right.tolist(), tree.feature.tolist(),
                tree.threshold.tolist(), probability.tolist(),
            ])
        return {"kind": "forest", "trees": forest}
    if isinstance(model, XGBClassifier):
        raw = json.loads(model.get_booster().save_raw(raw_format="json"))["learner"]
        prior = float(str(raw["learner_model_param"]["base_score"]).strip("[]"))
        trees = [
            [tree["left_children"], tree["right_children"], tree["split_indices"], tree["split_conditions"]]
            for tree in raw["gradient_booster"]["model"]["trees"]
        ]
        return {"kind": "xgboost", "bias": float(np.log(prior / (1 - prior))), "trees": trees}
    scaler, logistic = model.named_steps.values()
    return {
        "kind": "logistic",
        "mean": scaler.mean_.tolist(),
        "scale": scaler.scale_.tolist(),
        "weights": logistic.coef_[0].tolist(),
        "bias": float(logistic.intercept_[0]),
    }


def export_models(path, fitted_models, baseline, test, validation):
    export = []
    checks = []
    for name, features, columns, model, metrics in fitted_models:
        export.append({
            "name": name, "features": features, "columns": columns,
            "metrics": metrics, **serialize_model(model),
        })
        sample = validation[columns].iloc[[0, len(validation) // 3, len(validation) - 1]]
        checks.append({
            "model": name, "features": sample.to_numpy().tolist(),
            "probabilities": model.predict_proba(sample)[:, 1].tolist(),
        })
    artifact = {
        "models": export, "baseline": baseline,
        "test_count": len(test), "symbols": sorted(test.symbol.unique().tolist()),
        "test_start": test.label_next_week_ending.min().strftime("%Y-%m-%d"),
        "test_end": test.label_next_week_ending.max().strftime("%Y-%m-%d"),
        "verification": checks,
    }
    payload = json.dumps(artifact, separators=(",", ":")).encode()
    packed = base64.b64encode(gzip.compress(payload, mtime=0)).decode()
    Path(path).write_text(json.dumps({"gzip_base64": packed}) + "\n", encoding="utf-8")

def run(path, export_path):
    panel = pd.read_json(path, lines=True)
    date = "label_next_week_ending"
    panel[date] = pd.to_datetime(panel[date])
    panel = panel.dropna(subset=PRICE + RSI + [date, "label_next_week_return_pct"]).copy()
    panel[RSI[1:]] = panel[RSI[1:]].astype(float)
    panel[TARGET] = panel["label_next_week_return_pct"].gt(0).astype(int)
    train = panel.loc[panel[date] < "2018-01-01"]
    validation = panel.loc[panel[date].between("2018-01-01", "2021-07-31")]
    test = panel.loc[panel[date] >= "2021-08-01"]
    assert train[date].max() < validation[date].min() < test[date].min()
    development = pd.concat([train, validation])
    base_probability = np.full(len(test), development[TARGET].mean())
    comparisons = [row("Historical up rate", "None", test[TARGET], base_probability)]
    variants = {"Price and volume": PRICE, "Price, volume and RSI": PRICE + RSI}
    print(f"Training: {len(train)}, validation: {len(validation)}, test: {len(test)}.")
    print(f"Test dates: {test[date].min():%Y-%m-%d} to {test[date].max():%Y-%m-%d}.")
    fitted_models = []
    for name, models in candidates().items():
        selections = []
        for feature_set, columns in variants.items():
            ranked = []
            for model in models:
                fitted = clone(model).fit(train[columns], train[TARGET])
                score = roc_auc_score(validation[TARGET], fitted.predict_proba(validation[columns])[:, 1])
                ranked.append((score, model))
            score, selected = max(ranked, key=lambda item: item[0])
            fitted = clone(selected).fit(development[columns], development[TARGET])
            metrics = row(name, feature_set, test[TARGET], fitted.predict_proba(test[columns])[:, 1])
            comparisons.append(metrics)
            selections.append((score, (name, feature_set, columns, fitted, metrics)))
        fitted_models.append(max(selections, key=lambda item: item[0])[1])
    print(pd.DataFrame(comparisons).to_string(index=False, float_format=lambda x: f"{x:.4f}"))
    if export_path:
        export_models(export_path, fitted_models, comparisons[0], test, validation)



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", help="Path to weekly_prices_rsi.jsonl")
    parser.add_argument("--export", help="Write a compressed model artifact for the JavaScript API")
    args = parser.parse_args()
    run(args.data, args.export)
