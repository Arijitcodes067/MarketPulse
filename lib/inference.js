export function weekStart(date) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

export function nextWeek(date) {
  const monday = new Date(weekStart(date) + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() + 7);
  return monday.toISOString().slice(0, 10);
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function latestFeatures(rows) {
  const recent = rows.slice(-13);
  if (recent.length < 13 || recent.some((row, i) =>
    i > 0 && weekStart(row.week_ending) !== nextWeek(recent[i - 1].week_ending)
  )) return null;

  const close = recent.map((row) => row.adjusted_close);
  const volumes = recent.slice(-8).map((row) => row.volume);
  const returns = close.slice(1).map((value, index) => value / close[index] - 1).slice(-8);
  const mean = average(returns);
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 7;

  return [
    returns.at(-1), returns.at(-2), close.at(-1) / close.at(-5) - 1,
    close.at(-1) / close[0] - 1, Math.sqrt(variance), mean,
    volumes.at(-1) / average(volumes) - 1,
  ];
}

export function predict(features, model) {
  let values = features.map((value, i) => Math.fround((value - model.mean[i]) / model.scale[i]));
  for (const [i, { weights, bias }] of model.layers.entries()) {
    values = bias.map((offset, unit) => {
      const result = values.reduce((sum, value, j) => sum + value * weights[j][unit], offset);
      return Math.fround(i === model.layers.length - 1 ? result : Math.max(0, result));
    });
  }
  return values[0];
}
