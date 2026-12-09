import model from './model.json' with { type: 'json' };
import { latestFeatures, nextWeek, predict, weekStart } from './inference.js';

const DAY = 24 * 60 * 60 * 1000;
const ACCEPTED_SYMBOL = /^[A-Z0-9][A-Z0-9.:-]{0,23}$/;
const apiKey = () => process.env.ALPHA_VANTAGE_API_KEY;
export const validSymbol = (symbol) => ACCEPTED_SYMBOL.test(symbol);

export class MarketError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

async function db(path, body) {
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.SUPABASE_URL || !key) throw new Error('Market database is not configured');
  const options = body === undefined ? {} : {
    method: 'POST',
    body: JSON.stringify(body),
  };
  const response = await fetch(new URL('/rest/v1/' + path, process.env.SUPABASE_URL), {
    ...options,
    headers: {
      apikey: key,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Market database HTTP ' + response.status);
  if (response.status === 204 || response.headers.get('content-length') === '0') return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function getAlpha(params, key) {
  const url = new URL('https://www.alphavantage.co/query');
  url.search = new URLSearchParams({ ...params, apikey: key });
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  } catch {
    throw new MarketError('The market data provider is temporarily unreachable.');
  }
  if (!response.ok) throw new MarketError('The market data provider is temporarily unavailable.');
  const result = await response.json();
  if (result.Information || result.Note) {
    throw new MarketError('The data provider declined this request. It may be rate-limited or require additional access.');
  }
  return result;
}

async function claim(symbol, metered) {
  const reservation = await db('rpc/market_claim', { p_symbol: symbol, p_metered: metered });
  if (reservation === 'quota') throw new MarketError('The daily market data limit was reached. Saved results are still available.', 429);
  if (reservation === 'cooldown') throw new MarketError('This lookup was attempted recently. Try again in a few minutes.', 429);
}

function query(table, fields) {
  return db(table + '?' + new URLSearchParams(fields));
}

function marketWeek(now) {
  return weekStart(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(now));
}

function parseMarket(payload) {
  return Object.entries(payload['Weekly Adjusted Time Series'] || {})
    .filter(([week]) => /^\d{4}-\d{2}-\d{2}$/.test(week))
    .map(([week_ending, row]) => ({
      week_ending,
      reported_close: Number(row['4. close']),
      adjusted_close: Number(row['5. adjusted close']),
      volume: Number(row['6. volume']),
    }))
    .filter(({ reported_close, adjusted_close, volume }) =>
      [reported_close, adjusted_close, volume].every((value) => Number.isFinite(value) && value > 0))
    .sort((a, b) => a.week_ending.localeCompare(b.week_ending));
}

async function refresh(symbol, now, currentWeek) {
  const key = apiKey();
  if (!key && symbol !== 'IBM') throw new MarketError('Company market data needs an Alpha Vantage key in this deployment.');
  await claim(symbol, Boolean(key));

  const payload = await getAlpha({ function: 'TIME_SERIES_WEEKLY_ADJUSTED', symbol }, key || 'demo');
  const rows = parseMarket(payload);
  if (!rows.length) throw new MarketError('No weekly market data was found for this ticker.', 404);
  const latest = rows.at(-1);
  const complete = rows.filter((row) => row.week_ending < currentWeek).slice(-104);
  const asOf = complete.at(-1)?.week_ending;
  const features = latestFeatures(complete);
  const forecast = features && asOf && nextWeek(asOf) === currentWeek ? {
    as_of: asOf,
    target_week: currentWeek,
    model_version: model.version,
    return_pct: predict(features, model),
  } : null;

  await db('rpc/market_store', {
    p_symbol: symbol, p_rows: complete, p_quote_date: latest.week_ending,
    p_reported_close: latest.reported_close, p_fetched_at: now.toISOString(),
    p_forecast: forecast,
  });
}

export async function getMarket(symbol) {
  const now = new Date();
  const currentWeek = marketWeek(now);
  const load = () => query('market_state', {
    select: 'fetched_at,quote_date,reported_close', symbol: 'eq.' + symbol,
  });
  let [state] = await load();
  let notice = null;
  if (!state || now - new Date(state.fetched_at) >= DAY / 2) {
    try {
      await refresh(symbol, now, currentWeek);
      [state] = await load();
    } catch (error) {
      if (!state || !(error instanceof MarketError)) throw error;
      notice = error.message;
    }
  }

  const [weeks, forecasts] = await Promise.all([
    query('market_week', {
      select: 'week_ending,adjusted_close', symbol: 'eq.' + symbol, order: 'week_ending.desc', limit: '8',
    }),
    query('market_forecast', {
      select: 'as_of,target_week,return_pct,issued_at',
      symbol: 'eq.' + symbol, model_version: 'eq.' + model.version, order: 'target_week.desc', limit: '8',
    }),
  ]);
  const history = forecasts.map((forecast) => {
    const base = weeks.find((week) => week.week_ending === forecast.as_of);
    const actual = weeks.find((week) => weekStart(week.week_ending) === forecast.target_week);
    return {
      ...forecast,
      actual_pct: base && actual ? (actual.adjusted_close / base.adjusted_close - 1) * 100 : null,
    };
  });
  return {
    symbol, ...state, notice,
    forecast: history.find((item) => item.target_week === currentWeek) || null,
    history: history.filter((item) => item.target_week !== currentWeek),
    training_symbol: model.symbol,
    holdout_mae: model.holdout_mae,
  };
}

export async function searchMarket(term) {
  const [saved] = await query('market_search', {
    select: 'matches,fetched_at', term: 'eq.' + term,
  });
  if (saved && Date.now() - new Date(saved.fetched_at).getTime() < 7 * DAY) return saved.matches;

  const key = apiKey();
  if (!key) throw new MarketError('Company-name search needs an Alpha Vantage key. Try the IBM demo.');
  await claim('search:' + term, true);
  const result = await getAlpha({ function: 'SYMBOL_SEARCH', keywords: term }, key);
  if (!Array.isArray(result.bestMatches)) throw new MarketError('The provider did not return search results.');
  const matches = result.bestMatches.map((match) => ({
    symbol: match['1. symbol'],
    name: match['2. name'],
    region: match['4. region'],
    currency: match['8. currency'],
  })).filter((match) => validSymbol(match.symbol || '')).slice(0, 8);
  await db('market_search', { term, matches, fetched_at: new Date().toISOString() });
  return matches;
}

export function sendError(response, error) {
  if (error instanceof MarketError) return response.status(error.status).json({ error: error.message });
  console.error(error.message);
  return response.status(503).json({ error: 'Market data is temporarily unavailable.' });
}
