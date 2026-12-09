const get = (id) => document.getElementById(id);
const canvas = get('chart');
const context = canvas.getContext('2d');
const model = get('model');
const tooltip = get('chart-tooltip');
const range = Array.from(document.querySelectorAll('[data-weeks]'));
const dateFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en-US');
const preciseFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const percentFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const colors = getComputedStyle(document.documentElement);
const color = (token) => colors.getPropertyValue(token).trim();
const formatDate = (date, formatter = dateFormat) => formatter.format(new Date(date));
const formatPercent = (value) => `${percentFormat.format(value)}%`;
const set = (id, value) => { get(id).textContent = value; };

let data;
let weeks = 0;
let shown = [];
let selectedIndex = null;
let geometry;

function populateMetrics() {
  const tf = data.metrics.find(({ name }) => name === 'TensorFlow');
  const baseline = data.metrics.find(({ name }) => name === 'Zero change');
  const testPeriod = `${formatDate(data.test_start, monthFormat)} – ${formatDate(data.test_end, monthFormat)}`;
  const testCount = numberFormat.format(data.test_weeks);

  set('ticker', data.symbol);
  set('tensorflow-mae', preciseFormat.format(tf.mae));
  set('baseline-mae', preciseFormat.format(baseline.mae));
  set('test-weeks', testCount);
  set('test-period', testPeriod);
  set('history-weeks', `${numberFormat.format(data.observations)} weeks`);
  set('method-test-weeks', `${testCount} weeks`);
  set('history-period', `Data from ${formatDate(data.first_week)} to ${formatDate(data.last_week)}`);

  const sorted = [...data.metrics].sort((a, b) => a.mae - b.mae);
  const rows = sorted.map((metric) => {
    const row = document.createElement('tr');
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = ({
      TensorFlow: 'Neural network (MLP)',
      Ridge: 'Ridge regression',
      'Zero change': 'Zero-change baseline',
      'Trailing mean': '8-week mean baseline',
    })[metric.name] || metric.name;
    row.append(label);
    for (const score of [metric.mae, metric.rmse]) {
      const cell = document.createElement('td');
      cell.textContent = preciseFormat.format(score);
      row.append(cell);
    }
    return row;
  });
  get('metrics-rows').replaceChildren(...rows);

  const delta = tf.mae - baseline.mae;
  const magnitude = preciseFormat.format(Math.abs(delta));
  const comparison = Math.abs(delta) < 0.0005
    ? 'The MLP and zero-change baseline recorded the same MAE to three decimal places.'
    : `The MLP scored ${magnitude} percentage points ${delta < 0 ? 'lower' : 'higher'} than zero change on MAE.`;
  set('comparison-result', comparison);
}

function line(colorValue, x1, y1, x2, y2) {
  context.strokeStyle = colorValue;
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function plotSeries(key, stroke, width) {
  const { x, y } = geometry;
  context.strokeStyle = stroke;
  context.lineWidth = width;
  context.lineJoin = 'round';
  context.beginPath();
  shown.forEach((row, index) => {
    if (index === 0) context.moveTo(x(index), y(row[key]));
    else context.lineTo(x(index), y(row[key]));
  });
  context.stroke();
}

function draw() {
  if (!geometry) return;
  const { width, height, left, right, top, bottom, min, max, step, x, y } = geometry;
  context.clearRect(0, 0, width, height);
  context.font = '11px ui-monospace, monospace';
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  context.lineWidth = 1;
  context.fillStyle = color('--muted');
  for (let value = min; value <= max + step / 100; value += step) {
    const yPos = y(value);
    const isZero = Math.abs(value) < step / 100;
    line(color(isZero ? '--border' : '--grid'), left, yPos, right, yPos);
    context.fillText(`${Object.is(value, -0) ? 0 : Number(value.toFixed(2))}%`, left - 8, yPos);
  }

  const intervals = width < 480 ? 2 : width < 850 ? 4 : 6;
  context.textBaseline = 'top';
  for (let tick = 0; tick <= intervals; tick++) {
    const index = Math.round(tick * (shown.length - 1) / intervals);
    const xPos = x(index);
    line(color('--grid'), xPos, top, xPos, bottom);
    context.textAlign = tick === 0 ? 'left' : tick === intervals ? 'right' : 'center';
    const date = formatDate(shown[index].week, monthFormat);
    context.fillText(date, xPos, bottom + 11);
  }

  plotSeries('actual', color('--actual'), 1.35);
  plotSeries(model.value, color('--forecast'), 1.8);
  if (selectedIndex === null) return;

  const selected = shown[selectedIndex];
  const selectedX = x(selectedIndex);
  context.lineWidth = 1;
  context.setLineDash([3, 3]);
  line(color('--muted'), selectedX, top, selectedX, bottom);
  context.setLineDash([]);
  for (const [value, token] of [[selected.actual, '--actual'], [selected[model.value], '--forecast']]) {
    context.fillStyle = color(token);
    context.beginPath();
    context.arc(selectedX, y(value), 3.6, 0, 2 * Math.PI);
    context.fill();
  }
}

function resize() {
  if (!shown.length || !context) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  const left = 47;
  const right = width - 9;
  const top = 13;
  const bottom = height - 28;
  const values = shown.flatMap((row) => [row.actual, row[model.value]]);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const interval = Math.max(high - low, 1) / 5;
  const magnitude = 10 ** Math.floor(Math.log10(interval));
  const step = ([1, 2, 2.5, 5, 10].find((n) => n * magnitude >= interval) || 10) * magnitude;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step || step;
  geometry = {
    width, height, left, right, top, bottom, min, max, step,
    x: (index) => left + index * (right - left) / Math.max(shown.length - 1, 1),
    y: (value) => bottom - (value - min) * (bottom - top) / (max - min),
  };

  draw();
  if (selectedIndex !== null) showSelection(selectedIndex);
}

function showSelection(index, announce = false) {
  if (!geometry || !shown[index]) return;
  selectedIndex = index;
  const row = shown[index];
  const modelName = model.selectedOptions[0].textContent;
  const date = formatDate(row.week);
  const actual = formatPercent(row.actual);
  const predicted = formatPercent(row[model.value]);
  draw();
  set('tooltip-date', date);
  set('tooltip-model', modelName);
  set('tooltip-actual', actual);
  set('tooltip-forecast', predicted);
  tooltip.hidden = false;

  const xPos = geometry.x(index);
  const tooltipWidth = tooltip.offsetWidth;
  const chartEdge = geometry.width - tooltipWidth - 5;
  tooltip.style.left = `${Math.max(5, Math.min(chartEdge, xPos + 12 > chartEdge ? xPos - tooltipWidth - 12 : xPos + 12))}px`;
  tooltip.style.top = '12px';
  if (announce) set('chart-reading', `${date}. Actual return ${actual}. ${modelName} forecast ${predicted}.`);
}

function clearSelection() {
  selectedIndex = null;
  tooltip.hidden = true;
  draw();
}

function updateChart() {
  clearSelection();
  shown = weeks ? data.predictions.slice(-weeks) : data.predictions;
  const label = model.selectedOptions[0].textContent;
  set('chart-period', `${formatDate(shown[0].week)} – ${formatDate(shown.at(-1).week)}`);
  set('legend-model', label);
  canvas.setAttribute('aria-label', `Actual weekly returns versus ${label} forecasts for ${shown.length} test weeks`);
  resize();
}

canvas.addEventListener('pointermove', (event) => {
  if (!geometry) return;
  const { left, right } = geometry;
  const pointerX = event.clientX - canvas.getBoundingClientRect().left;
  const position = (pointerX - left) / (right - left);
  showSelection(Math.min(shown.length - 1, Math.max(0, Math.round(position * (shown.length - 1)))));
});
canvas.addEventListener('pointerleave', clearSelection);
canvas.addEventListener('blur', clearSelection);
canvas.addEventListener('keydown', (event) => {
  if (!shown.length) return;
  const last = shown.length - 1;
  const current = selectedIndex ?? (event.key === 'ArrowLeft' ? shown.length : -1);
  const index = {
    ArrowLeft: Math.max(0, current - 1),
    ArrowRight: Math.min(last, current + 1),
    Home: 0,
    End: last,
  }[event.key];
  if (event.key === 'Escape') clearSelection();
  if (index === undefined) return;
  event.preventDefault();
  showSelection(index, true);
});

range.forEach((button) => button.addEventListener('click', () => {
  if (!data) return;
  weeks = Number(button.dataset.weeks);
  range.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
  updateChart();
}));
model.addEventListener('change', updateChart);
new ResizeObserver(resize).observe(canvas);

async function load() {
  try {
    const response = await fetch('./data.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
    if (!data.predictions.length) throw new Error('The prediction series is empty');
    populateMetrics();
    get('status').hidden = true;
    get('results').hidden = false;
    updateChart();
  } catch (error) {
    console.error(error);
    set('status', 'The evaluation results could not be loaded. Try refreshing the page.');
  }
}

load();
