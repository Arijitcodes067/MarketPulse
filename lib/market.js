import model from './panel-model.json' with { type: 'json' };
import { marketRsi, scoreForecasts } from './analytics.js';
import { directionResults } from './direction.js';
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

async function db(path, body, prefer = 'resolution=merge-duplicates,return=minimal') {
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
      Prefer: prefer,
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
    const notice = String(result.Information || result.Note);
    if (/premium|subscription|entitlement/i.test(notice)) {
      throw new MarketError('This data requires additional Alpha Vantage access.', 403);
    }
    if (/rate limit|requests per day|call frequency/i.test(notice)) {
      throw new MarketError('Alpha Vantage is limiting requests right now.', 429);
    }
    throw new MarketError('The data provider could not supply these results.');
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

  await db('rpc/market_store', {
    p_symbol: symbol, p_rows: complete, p_quote_date: latest.week_ending,
    p_reported_close: latest.reported_close, p_fetched_at: now.toISOString(),
    p_forecast: null,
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

  const forecastRows = () => query('market_forecast', {
    select: 'as_of,target_week,return_pct,issued_at,model_version',
    symbol: 'eq.' + symbol, order: 'target_week.desc,issued_at.desc', limit: '104',
  });
  const [weeks, existing] = await Promise.all([getWeeklyHistory(symbol), forecastRows()]);
  const asOf = weeks.at(-1)?.week_ending;
  const features = asOf && nextWeek(asOf) === currentWeek ? latestFeatures(weeks) : null;
  const rsi = marketRsi(weeks);
  let forecast = existing.find((item) => item.model_version === model.version && item.target_week === currentWeek);
  if (!forecast && features) {
    const candidate = {
      symbol, as_of: asOf, target_week: currentWeek, model_version: model.version,
      return_pct: predict(features, model), issued_at: now.toISOString(),
    };
    await db('market_forecast', candidate, 'resolution=ignore-duplicates,return=minimal');
    forecast = (await forecastRows()).find((item) =>
      item.target_week === currentWeek && item.model_version === model.version);
  }

  const closes = new Map(weeks.map((week) => [week.week_ending, week.adjusted_close]));
  const byMonday = new Map(weeks.map((week) => [weekStart(week.week_ending), week]));
  const history = existing.filter((item) => item.target_week < currentWeek).map((item) => {
    const base = closes.get(item.as_of);
    const actual = byMonday.get(item.target_week);
    const issuedBeforeFinalSession = actual && item.issued_at.slice(0, 10) < actual.week_ending;
    return {
      ...item,
      actual_pct: base && issuedBeforeFinalSession ? (actual.adjusted_close / base - 1) * 100 : null,
    };
  });
  return {
    symbol, ...state, notice, forecast: forecast || null, rsi,
    direction: directionResults(symbol, asOf, currentWeek, features, rsi),
    history: history.slice(0, 8), scorecard: scoreForecasts(history),
    model: {
      training_symbols: model.symbols,
      holdout: model.per_symbol[symbol] || null,
      metrics: model.metrics, test_count: model.test_count,
      test_start: model.test_start, test_end: model.test_end,
      range_half_width: model.range_half_width, range_test_coverage: model.range_test_coverage,
    },
  };
}

export async function getWeeklyHistory(symbol) {
  const rows = await query('market_week', {
    select: 'week_ending,adjusted_close,volume', symbol: 'eq.' + symbol, order: 'week_ending.desc', limit: '104',
  });
  return rows.reverse();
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

export async function getNewsSentiment(symbol) {
  const cacheTerm = '@news:' + symbol;
  const [saved] = await query('market_search', {
    select: 'matches,fetched_at', term: 'eq.' + cacheTerm,
  });
  const cached = saved?.matches;
  const age = saved ? Date.now() - new Date(saved.fetched_at).getTime() : Infinity;
  const save = (matches) => db('market_search', {
    term: cacheTerm, matches, fetched_at: new Date().toISOString(),
  });
  if (cached?.articles && age < DAY / 24) return cached;
  if (cached?.error && age < DAY / 4) throw new MarketError(cached.error, 403);

  const key = apiKey();
  let payload = null;
  let isDemo = false;
  let providerError = null;
  if (key) {
    try {
      await claim('news:' + symbol, true);
      payload = await getAlpha({ function: 'NEWS_SENTIMENT', tickers: symbol, limit: 50 }, key);
    } catch (error) {
      if (!(error instanceof MarketError)) throw error;
      providerError = error;
    }
  }
  if (!payload && cached?.articles) return { ...cached, is_cached: true };
  if (!payload && symbol === 'AAPL') {
    payload = await getAlpha({ function: 'NEWS_SENTIMENT', tickers: symbol }, 'demo');
    isDemo = true;
  }
  if (!Array.isArray(payload?.feed)) {
    if (!key || providerError?.status === 403) {
      const error = 'News sentiment for this ticker requires Alpha Vantage Premium. Apple (AAPL) has a free demo sample.';
      await save({ error });
      throw new MarketError(error, 403);
    }
    if (providerError?.status === 429) {
      throw new MarketError('No saved headlines for this ticker yet. The provider is cooling down. Apple (AAPL) has a free demo sample.', 429);
    }
    throw new MarketError('Alpha Vantage did not provide headlines for this ticker. Apple (AAPL) has a free demo sample.');
  }

  const links = new Set();
  const articles = [];
  for (const item of payload.feed) {
    const sentiment = item.ticker_sentiment?.find((record) => record.ticker === symbol);
    const score = Number(sentiment?.ticker_sentiment_score);
    const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(item.time_published);
    if (!Number.isFinite(score) || score < -1 || score > 1 || !match) continue;
    let url;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || links.has(url.href)) continue;
    const [, year, month, day, hour, minute, second] = match;
    const publishedAt = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
    if (!Number.isFinite(Date.parse(publishedAt)) || Date.parse(publishedAt) > Date.now()) continue;
    links.add(url.href);
    articles.push({
      title: String(item.title || '').slice(0, 220),
      source: String(item.source || '').slice(0, 80),
      url: url.href, published_at: publishedAt, score,
    });
  }
  articles.sort((left, right) => right.published_at.localeCompare(left.published_at));
  const recent = articles.slice(0, 10);
  const result = {
    is_demo: isDemo, count: recent.length, articles: recent,
    average: recent.length ? recent.reduce((sum, item) => sum + item.score, 0) / recent.length : null,
  };
  await save(result);
  return result;
}

export function sendError(response, error) {
  if (error instanceof MarketError) return response.status(error.status).json({ error: error.message });
  console.error(error.message);
  return response.status(503).json({ error: 'Market data is temporarily unavailable.' });
}
