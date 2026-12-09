import { gunzipSync } from 'node:zlib';
import packed from './direction-models.json' with { type: 'json' };

const artifact = JSON.parse(gunzipSync(Buffer.from(packed.gzip_base64, 'base64')));
const sigmoid = (value) => 1 / (1 + Math.exp(-value));

export function probabilityUp(model, features) {
  if (model.kind === 'logistic') {
    return sigmoid(features.reduce((sum, value, i) =>
      sum + (value - model.mean[i]) / model.scale[i] * model.weights[i], model.bias));
  }

  const input = features.map(Math.fround);
  if (model.kind === 'forest') {
    const sum = model.trees.reduce((total, [left, right, columns, thresholds, probabilities]) => {
      let leaf = 0;
      while (left[leaf] !== -1) leaf = input[columns[leaf]] <= thresholds[leaf] ? left[leaf] : right[leaf];
      return total + probabilities[leaf];
    }, 0);
    return sum / model.trees.length;
  }

  if (model.kind !== 'xgboost') throw new Error('Unknown direction model');
  const margin = model.trees.reduce((total, [left, right, columns, conditions]) => {
    let leaf = 0;
    while (left[leaf] !== -1) leaf = input[columns[leaf]] < conditions[leaf] ? left[leaf] : right[leaf];
    return total + conditions[leaf];
  }, model.bias);
  return sigmoid(margin);
}

const columns = [
  'return_1w', 'return_previous_week', 'momentum_4w', 'momentum_12w',
  'volatility_8w', 'mean_return_8w', 'relative_volume_8w',
];

export function directionResults(symbol, asOf, targetWeek, values, rsi) {
  const inputs = Object.fromEntries(columns.map((column, i) => [column, values?.[i]]));
  if (rsi) Object.assign(inputs, {
    rsi_14w: rsi.value,
    rsi_in_63_70: Number(rsi.in_watch_band),
    rsi_entered_63_70: Number(rsi.entered_watch_band),
    rsi_above_70: Number(rsi.above_70),
  });
  return {
    as_of: asOf || null, target_week: targetWeek, test_count: artifact.test_count,
    baseline: artifact.baseline, evaluated_ticker: artifact.symbols.includes(symbol),
    models: artifact.models.map((model) => {
      const features = model.columns.map((key) => inputs[key]);
      return {
        name: model.name, features: model.features, metrics: model.metrics,
        probability: values && features.every(Number.isFinite) ? probabilityUp(model, features) : null,
      };
    }),
  };
}
