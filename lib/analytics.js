import { nextWeek, weekStart } from './inference.js';

export function compareWeeklyReturns(stock, benchmark, window) {
  const reference = new Map(benchmark.map((row) => [weekStart(row.week_ending), row.adjusted_close]));
  const aligned = stock.map((row) => ({
    week: weekStart(row.week_ending),
    price: row.adjusted_close,
    benchmark: reference.get(weekStart(row.week_ending)),
  })).filter((row) => row.benchmark !== undefined).slice(-(window + 1));

  if (aligned.length !== window + 1 || aligned.some((row, i) =>
    i > 0 && row.week !== nextWeek(aligned[i - 1].week)
  )) return null;

  const start = aligned[0];
  const points = aligned.map((row) => ({
    week: row.week,
    stock: 100 * (row.price / start.price - 1),
    benchmark: 100 * (row.benchmark / start.benchmark - 1),
  }));
  let peak = start.price;
  let drawdown = 0;
  for (const { price } of aligned) {
    peak = Math.max(peak, price);
    drawdown = Math.min(drawdown, (price / peak - 1) * 100);
  }
  const returns = aligned.slice(1).map((row, i) => row.price / aligned[i].price - 1);
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  return { points, drawdown, volatility: Math.sqrt(variance * 52) * 100 };
}

export function scoreForecasts(history) {
  const groups = new Map();
  for (const { model_version, actual_pct, return_pct } of history) {
    if (!Number.isFinite(actual_pct)) continue;
    const tally = groups.get(model_version) || { count: 0, error: 0, zero: 0 };
    tally.count++;
    tally.error += Math.abs(actual_pct - return_pct);
    tally.zero += Math.abs(actual_pct);
    groups.set(model_version, tally);
  }
  return [...groups].map(([version, { count, error, zero }]) => ({
    version, count, mae: error / count, baseline_mae: zero / count,
  }));
}

export function marketRsi(rows, period = 14) {
  let start = rows.length - 1;
  while (start > 0 && weekStart(rows[start].week_ending) === nextWeek(rows[start - 1].week_ending)) {
    start--;
  }
  const prices = rows.slice(Math.max(start, 0)).map((row) => row.adjusted_close);
  if (prices.length <= period) return null;

  const changes = prices.slice(1).map((price, i) => price - prices[i]);
  let gain = 0;
  let loss = 0;
  for (const change of changes.slice(0, period)) {
    gain += Math.max(change, 0) / period;
    loss += Math.max(-change, 0) / period;
  }
  const rsi = () => gain === 0 && loss === 0 ? 50
    : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  let previous = null;
  for (const change of changes.slice(period)) {
    previous = rsi();
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
  }
  const value = rsi();
  const inBand = (score) => score !== null && score >= 63 && score <= 70;
  return {
    value, as_of: rows.at(-1).week_ending, period,
    in_watch_band: inBand(value),
    entered_watch_band: previous !== null && inBand(value) && !inBand(previous),
    above_70: value > 70,
  };
}
