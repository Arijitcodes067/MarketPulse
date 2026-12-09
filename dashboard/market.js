const lookup = (id) => document.getElementById(id);
const marketForm = lookup('market-form');
const searchResults = lookup('company-matches');
const marketStatus = lookup('market-status');
const marketResults = lookup('market-results');
let latestRequest = 0;
let selectedCompany = null;
let selectedComparison = null;
let watched = [];
try {
  const saved = JSON.parse(localStorage.getItem('marketpulse-watchlist') || '[]');
  if (Array.isArray(saved)) watched = saved.filter((item) => typeof item?.symbol === 'string').slice(0, 20);
} catch {
  watched = [];
}

function showWatchlist() {
  const list = lookup('watchlist-items');
  list.replaceChildren();
  lookup('watchlist-empty').hidden = watched.length > 0;
  for (const company of watched) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'market-button';
    button.textContent = company.symbol;
    button.addEventListener('click', () => showMarket(company.symbol, company.name, company.currency));
    row.append(button);
    list.append(row);
  }
  if (!selectedCompany) return;
  const isSaved = watched.some((company) => company.symbol === selectedCompany.symbol);
  const toggle = lookup('watchlist-toggle');
  toggle.textContent = isSaved ? 'Remove from watchlist' : 'Save to watchlist';
  toggle.disabled = !isSaved && watched.length >= 20;
}

lookup('watchlist-toggle').addEventListener('click', () => {
  const index = watched.findIndex((company) => company.symbol === selectedCompany.symbol);
  if (index >= 0) watched.splice(index, 1);
  else if (watched.length < 20) watched.push(selectedCompany);
  try {
    localStorage.setItem('marketpulse-watchlist', JSON.stringify(watched));
  } catch {
    marketStatus.textContent = 'The watchlist is available until you close this page.';
  }
  showWatchlist();
});

function showRsi(rsi) {
  const display = lookup('market-rsi');
  display.textContent = rsi ? rsi.value.toFixed(2) : 'Unavailable';
  display.classList.toggle('rsi-watch', Boolean(rsi?.in_watch_band || rsi?.above_70));
  let status = 'Needs 15 consecutive completed closes.';
  if (rsi) {
    const band = rsi.above_70 ? 'Above 70 · overbought'
      : rsi.in_watch_band ? (rsi.entered_watch_band ? 'Just entered' : 'In') + ' the 63–70 watch band'
      : 'Below the 63–70 watch band';
    status = band + ' · ' + dateLabel(rsi.as_of);
  }
  lookup('market-rsi-status').textContent = status;
}

lookup('news-load').addEventListener('click', async () => {
  if (!selectedCompany) return;
  const company = selectedCompany;
  const button = lookup('news-load');
  const status = lookup('news-status');
  const list = lookup('news-articles');
  button.disabled = true;
  status.textContent = 'Checking news…';
  list.hidden = true;
  try {
    const news = await getJson('/api/news', { symbol: company.symbol });
    if (selectedCompany !== company) return;
    list.replaceChildren();
    for (const story of news.articles) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = story.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = story.title || 'Read article';
      const details = document.createElement('small');
      details.textContent = [story.source, dateLabel(story.published_at), 'Sentiment ' + story.score.toFixed(2)]
        .filter(Boolean).join(' · ');
      row.append(link, details);
      list.append(row);
    }
    list.hidden = !news.count;
    status.textContent = news.count
      ? (news.is_demo ? 'Provider demo sample. ' : news.is_cached ? 'Saved headlines. ' : '')
        + 'Average ticker sentiment: ' + news.average.toFixed(2) + ' across ' + news.count
        + ' headlines on a −1 to +1 scale.'
      : 'No scored headlines were returned for this ticker.';
  } catch (error) {
    if (selectedCompany === company) status.textContent = error.message;
  } finally {
    if (selectedCompany === company) button.disabled = false;
  }
});

function showComparison() {
  const item = selectedComparison.windows[lookup('benchmark-window').value];
  lookup('benchmark-values').hidden = !item;
  if (!item) {
    lookup('benchmark-period').textContent = 'This period needs more matching weekly observations.';
    return;
  }
  const start = item.points[0];
  const end = item.points.at(-1);
  lookup('benchmark-period').textContent = dateLabel(start.week) + ' to ' + dateLabel(end.week) + ' (weeks beginning)';
  lookup('benchmark-stock').textContent = percent(end.stock);
  lookup('benchmark-spy').textContent = percent(end.benchmark);
  lookup('benchmark-relative').textContent = signedPoints(end.stock - end.benchmark);
  lookup('benchmark-drawdown').textContent = percent(item.drawdown);
  lookup('benchmark-volatility').textContent = item.volatility.toFixed(2) + '%';
}

lookup('benchmark-window').addEventListener('change', showComparison);
lookup('benchmark-load').addEventListener('click', async () => {
  if (!selectedCompany) return;
  const company = selectedCompany;
  const button = lookup('benchmark-load');
  button.disabled = true;
  lookup('benchmark-status').textContent = 'Loading the benchmark…';
  try {
    const data = await getJson('/api/compare', { symbol: company.symbol });
    if (selectedCompany !== company) return;
    selectedComparison = data;
    lookup('benchmark-results').hidden = false;
    lookup('benchmark-status').textContent = '';
    showComparison();
  } catch (error) {
    if (selectedCompany === company) lookup('benchmark-status').textContent = error.message;
  } finally {
    if (selectedCompany === company) button.disabled = false;
  }
});

function signedPoints(value) {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
  }).format(value) + ' pp';
}

function showDirections(direction, symbol) {
  lookup('direction-section').hidden = !direction;
  if (!direction) return;
  const body = lookup('direction-rows');
  body.replaceChildren();
  const available = direction.models.some((model) => model.probability !== null);
  const week = available ? 'Week of ' + dateLabel(direction.target_week) + '. ' : 'Recent weekly inputs unavailable. ';
  const tickerNote = direction.evaluated_ticker ? '' : 'This ticker was outside the historical evaluation. ';
  lookup('direction-status').textContent = symbol + ' · ' + week + tickerNote + 'Historical scores use '
    + direction.test_count.toLocaleString('en-US') + ' ticker-weeks.';
  const format = new Intl.NumberFormat('en-US', {style: 'percent', maximumFractionDigits: 1});
  for (const model of [...direction.models, {
    name: 'Always-up baseline', probability: null, metrics: direction.baseline,
  }]) {
    const row = body.insertRow();
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = model.name;
    row.append(heading);
    for (const value of [
      model.probability === null ? '—' : format.format(model.probability),
      format.format(model.metrics.accuracy), model.metrics.roc_auc.toFixed(3),
    ]) row.insertCell().textContent = value;
  }
}

function showScorecard(rows) {
  const body = lookup('scorecard-rows');
  body.replaceChildren();
  for (const result of rows) {
    const row = body.insertRow();
    for (const value of [
      result.version.slice(0, 8), result.count,
      result.mae.toFixed(2) + ' pp', result.baseline_mae.toFixed(2) + ' pp',
    ]) row.insertCell().textContent = value;
  }
  lookup('scorecard-table').hidden = rows.length === 0;
  lookup('scorecard-status').textContent = rows.length
    ? 'Only forecasts issued before the final recorded session of the target week are scored.'
    : 'No published forecasts have resolved for this ticker yet. Historical model testing is shown separately.';
}


function dateLabel(date) {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium', timeZone: 'UTC',
  }).format(new Date(date));
}

function percent(value) {
  return new Intl.NumberFormat('en-US', {
    style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
  }).format(value / 100);
}

async function getJson(path, params) {
  const response = await fetch(path + '?' + new URLSearchParams(params));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Market data could not be loaded.');
  return data;
}

function showHistory(history) {
  const table = lookup('market-history');
  const body = lookup('market-history-rows');
  body.replaceChildren();
  for (const item of history) {
    const row = body.insertRow();
    for (const value of [
      dateLabel(item.target_week), percent(item.return_pct),
      item.actual_pct === null ? 'Unavailable' : percent(item.actual_pct),
    ]) row.insertCell().textContent = value;
  }
  table.hidden = history.length === 0;
}

async function showMarket(symbol, name, currency) {
  const request = ++latestRequest;
  selectedCompany = null;
  selectedComparison = null;
  lookup('news-articles').hidden = true;
  lookup('news-load').disabled = false;
  lookup('news-status').textContent = 'See recent headlines and their sentiment for this ticker.';
  lookup('benchmark-results').hidden = true;
  lookup('benchmark-load').disabled = false;
  lookup('benchmark-status').textContent = 'Compare cumulative returns over matching completed trading weeks.';
  searchResults.hidden = true;
  marketResults.hidden = true;
  showDirections(null);
  marketStatus.textContent = 'Loading market data for ' + symbol + '…';
  try {
    const data = await getJson('/api/market', { symbol });
    if (request !== latestRequest) return;
    const { forecast, model } = data;
    selectedCompany = { symbol, name, currency };
    showWatchlist();
    lookup('market-company').textContent = name ? name + ' (' + symbol + ')' : symbol;
    const priceFormat = currency ? { style: 'currency', currency } : { maximumFractionDigits: 2 };
    lookup('market-close').textContent = new Intl.NumberFormat('en-US', priceFormat).format(data.reported_close);
    lookup('market-close-date').textContent = 'As of ' + dateLabel(data.quote_date);
    lookup('market-forecast').textContent = forecast ? percent(forecast.return_pct) : 'Unavailable';
    lookup('forecast-date').textContent = forecast
      ? 'Week of ' + dateLabel(forecast.target_week) + ' · inputs through ' + dateLabel(forecast.as_of)
      : 'A forecast needs 13 consecutive completed weeks and recent provider data.';
    lookup('market-updated').textContent = new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(data.fetched_at));
    const coverage = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
      .format(model.range_test_coverage);
    const range = forecast
      ? 'Historical-error range: ' + percent(forecast.return_pct - model.range_half_width)
        + ' to ' + percent(forecast.return_pct + model.range_half_width) + '. '
      : '';
    const holdout = model.holdout
      ? symbol + ' holdout: ' + model.holdout.model.mae.toFixed(2) + ' pp MAE over '
        + model.holdout.count + ' weeks. '
      : 'Model accuracy for ' + symbol + ' has not been established. ';
    lookup('market-model-note').textContent = range + holdout + 'The range covered ' + coverage
      + ' of returns in the combined historical test.';
    showRsi(data.rsi);
    showDirections(data.direction, symbol);
    showScorecard(data.scorecard);
    lookup('panel-backtest').textContent = 'Current MLP historical test: '
      + model.metrics.selected_model.mae.toFixed(3) + ' pp MAE vs '
      + model.metrics.zero_change.mae.toFixed(3) + ' pp for zero change across '
      + model.test_count.toLocaleString('en-US') + ' ticker-weeks.';
    showHistory(data.history);
    marketResults.hidden = false;
    marketStatus.textContent = data.notice ? 'Showing saved data. ' + data.notice : '';
  } catch (error) {
    if (request === latestRequest) marketStatus.textContent = error.message;
  }
}

marketForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = lookup('company-query').value.trim();
  if (event.submitter?.value === 'ticker') {
    showMarket(query.toUpperCase());
    return;
  }

  const request = ++latestRequest;
  searchResults.hidden = true;
  searchResults.replaceChildren();
  marketStatus.textContent = 'Searching for ' + query + '…';
  try {
    const { matches } = await getJson('/api/search', { q: query });
    if (request !== latestRequest) return;
    for (const match of matches) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = [match.name, match.symbol, match.region].filter(Boolean).join(' · ');
      button.addEventListener('click', () => showMarket(match.symbol, match.name, match.currency));
      row.append(button);
      searchResults.append(row);
    }
    searchResults.hidden = matches.length === 0;
    marketStatus.textContent = matches.length ? 'Select a company.' : 'No matches found. You can also open a ticker directly.';
  } catch (error) {
    if (request === latestRequest) marketStatus.textContent = error.message;
  }
});

showWatchlist();
showMarket('IBM', 'IBM', 'USD');
