const lookup = (id) => document.getElementById(id);
const marketForm = lookup('market-form');
const searchResults = lookup('company-matches');
const marketStatus = lookup('market-status');
const marketResults = lookup('market-results');
let latestRequest = 0;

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
  searchResults.hidden = true;
  marketResults.hidden = true;
  marketStatus.textContent = 'Loading market data for ' + symbol + '…';
  try {
    const data = await getJson('/api/market', { symbol });
    if (request !== latestRequest) return;
    const { forecast } = data;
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
    lookup('market-model-note').textContent = data.training_symbol === symbol
      ? 'IBM holdout average error: ' + data.holdout_mae.toFixed(2) + ' percentage points.'
      : 'This model was trained on IBM. Its accuracy for ' + symbol + ' has not been established.';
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

showMarket('IBM', 'IBM', 'USD');
