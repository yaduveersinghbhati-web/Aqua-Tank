'use strict';

const $ = (id) => document.getElementById(id);

const TH = { full: 80, good: 50, low: 20, critical: 10, overflow: 95 };
const RANGES = { '1h': 3600e3, '6h': 6 * 3600e3, '12h': 12 * 3600e3 };
const TIME_FMT = { hour: '2-digit', minute: '2-digit' };

let tanks = [];          // latest list from /api/status
let history = {};        // { "1": [{t, pct}], "2": [...] }
let range = '6h';
let serverOffset = 0;    // server clock minus client clock (ms)

/* ---------------- helpers ---------------- */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function timeAgo(sec) {
  if (sec < 60) return sec + 's ago';
  if (sec < 3600) return Math.floor(sec / 60) + ' min ago';
  return Math.floor(sec / 3600) + ' h ago';
}

function fmtDuration(hours) {
  const mins = Math.max(1, Math.round(hours * 60));
  if (mins < 60) return mins + ' min';
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? h + ' h ' + m + ' min' : h + ' h';
}

function levelInfo(p) {
  if (p >= TH.full) return { text: 'Full', cls: 'ok' };
  if (p >= TH.good) return { text: 'Good', cls: 'ok' };
  if (p >= TH.low) return { text: 'Moderate', cls: 'info' };
  if (p >= TH.critical) return { text: 'Low', cls: 'warn' };
  return { text: 'Critical', cls: 'bad' };
}

/* ---------------- theme ---------------- */
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', t === 'dark' ? '#060f1c' : '#f3f7fc');
}
applyTheme(document.documentElement.getAttribute('data-theme') || 'light');

$('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem('theme', next); } catch (e) {}
});

if (window.matchMedia) {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const onChange = (e) => {
    let saved = null;
    try { saved = localStorage.getItem('theme'); } catch (_) {}
    if (!saved) applyTheme(e.matches ? 'dark' : 'light');
  };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
}

/* ---------------- trend ---------------- */
// Linear regression over the last 30 minutes, in % per hour
function trendFor(id) {
  const h = history[id] || [];
  if (h.length < 3) return null;
  const end = h[h.length - 1].t;
  const pts = h.filter((p) => end - p.t <= 30 * 60e3);
  if (pts.length < 3) return null;
  const x0 = pts[0].t;
  const xs = pts.map((p) => (p.t - x0) / 3.6e6);
  const ys = pts.map((p) => p.pct);
  const n = pts.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) * (xs[i] - mx);
  }
  return den === 0 ? null : num / den;
}

function trendText(t, pct) {
  if (!t.online) return 'No live data';
  const r = trendFor(t.id);
  if (r === null) return 'Gathering trend data...';
  const abs = Math.abs(r);
  if (abs < 1.5) return '\u25CF Stable';
  if (r > 0) {
    const eta = (100 - pct) / r;
    const showEta = pct < 99 && eta < 48;
    return '\u25B2 Rising ' + abs.toFixed(1) + '%/h' + (showEta ? ' \u00B7 full in ~' + fmtDuration(eta) : '');
  }
  const eta = pct / abs;
  const showEta = pct > 1 && eta < 48;
  return '\u25BC Falling ' + abs.toFixed(1) + '%/h' + (showEta ? ' \u00B7 empty in ~' + fmtDuration(eta) : '');
}

/* ---------------- tank cards ---------------- */
function buildCard(t, idx) {
  const el = document.createElement('article');
  el.className = 'card tank-card';
  el.dataset.id = t.id;
  el.style.setProperty('--tc', 'var(--c' + (idx + 1) + ')');
  el.innerHTML =
    '<div class="tc-head">' +
      '<div class="tc-title"><span class="dot"></span><div><h2 data-f="name"></h2><div class="loc" data-f="loc"></div></div></div>' +
      '<span class="tag" data-f="state">--</span>' +
    '</div>' +
    '<div class="tc-main">' +
      '<div class="gauge">' +
        '<div class="scale"><span>100</span><span>75</span><span>50</span><span>25</span><span>0</span></div>' +
        '<div class="tank"><div class="water" data-f="water"></div></div>' +
      '</div>' +
      '<div class="readout">' +
        '<div class="big"><b data-f="pct">--</b><span>%</span></div>' +
        '<span class="tag" data-f="level">Waiting</span>' +
        '<div class="trend" data-f="trend">Gathering trend data...</div>' +
      '</div>' +
    '</div>' +
    '<div class="metrics">' +
      '<div class="metric"><div class="k">Inlet valve</div><div class="v" data-f="valve">--</div></div>' +
      '<div class="metric"><div class="k">Control mode</div><div class="v" data-f="mode">--</div></div>' +
      '<div class="metric"><div class="k">Distance to water</div><div class="v" data-f="dist">--</div></div>' +
      '<div class="metric"><div class="k">Sensor</div><div class="v" data-f="sensor">--</div></div>' +
    '</div>' +
    '<div class="tc-foot"><span data-f="age">--</span><span data-f="clock"></span></div>';
  return el;
}

function updateCard(card, t) {
  const q = (n) => card.querySelector('[data-f="' + n + '"]');
  const hasData = typeof t.pct === 'number';
  const p = hasData ? Math.max(0, Math.min(100, t.pct)) : 0;

  q('name').textContent = t.name;
  q('loc').textContent = t.loc || 'Location not set';
  card.classList.toggle('offline', !t.online);

  const state = q('state');
  if (t.online) { state.textContent = 'Online'; state.className = 'tag ok'; }
  else if (hasData) { state.textContent = 'Offline'; state.className = 'tag bad'; }
  else { state.textContent = 'No data'; state.className = 'tag'; }

  q('water').style.height = p + '%';
  card.querySelector('.tank').classList.toggle('empty', p < 1);
  q('pct').textContent = hasData ? Math.round(p) : '--';

  const level = q('level');
  if (!hasData) { level.textContent = 'Waiting'; level.className = 'tag'; }
  else if (!t.valid) { level.textContent = 'Sensor fault'; level.className = 'tag bad'; }
  else { const info = levelInfo(p); level.textContent = info.text; level.className = 'tag ' + info.cls; }

  q('trend').textContent = hasData ? trendText(t, p) : 'Waiting for the first reading';

  const valve = q('valve');
  if (!hasData) { valve.textContent = '--'; valve.className = 'v'; }
  else if (t.valve) { valve.textContent = 'Open \u00B7 Filling'; valve.className = 'v s-ok pulse'; }
  else { valve.textContent = 'Closed'; valve.className = 'v s-off'; }

  q('mode').textContent = hasData ? String(t.mode || t.commandMode || '--').toUpperCase() : '--';
  q('dist').textContent = Number.isFinite(t.dist) ? t.dist.toFixed(1) + ' cm' : '--';

  const sensor = q('sensor');
  if (!hasData) { sensor.textContent = '--'; sensor.className = 'v'; }
  else if (t.valid) { sensor.textContent = 'Healthy'; sensor.className = 'v s-ok'; }
  else { sensor.textContent = 'Fault'; sensor.className = 'v s-bad'; }

  q('age').textContent = t.ageSec != null ? 'Updated ' + timeAgo(t.ageSec) : 'No reading yet';
  q('clock').textContent = t.ageSec != null
    ? 'Last reading ' + new Date(Date.now() - t.ageSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
}

function renderCards() {
  if (!tanks.length) return;
  const box = $('tanks');
  box.querySelectorAll('.skeleton').forEach((e) => e.remove());
  tanks.forEach((t, i) => {
    let card = Array.from(box.children).find((c) => c.dataset && c.dataset.id === t.id);
    if (!card) { card = buildCard(t, i); box.appendChild(card); }
    updateCard(card, t);
  });
}

/* ---------------- water inlet ---------------- */
// The inlet is on while at least one valve is open.
// If the device sends an "inlet" boolean, that value is used instead.
function inletStatus() {
  const live = tanks.filter((t) => t.online && typeof t.pct === 'number');
  if (!live.length) {
    return { state: 'unknown', text: 'Unknown', sub: 'No live data from the tanks', tag: 'No data', cls: '' };
  }
  const on = live.some((t) => (typeof t.inlet === 'boolean' ? t.inlet : t.valve));
  if (on) {
    return { state: 'on', text: 'On', sub: 'Water is flowing in because at least one valve is open', tag: 'ON', cls: 'ok' };
  }
  return { state: 'off', text: 'Off', sub: 'Both valves are closed, so the water inlet is off', tag: 'OFF', cls: 'info' };
}

function renderInlet() {
  const s = inletStatus();
  $('inlet').dataset.state = s.state;
  $('inletState').textContent = s.text;
  $('inletSub').textContent = s.sub;
  const tag = $('inletTag');
  tag.textContent = s.tag;
  tag.className = 'tag' + (s.cls ? ' ' + s.cls : '');
}

/* ---------------- alerts + summary ---------------- */
function computeAlerts() {
  const out = [];
  for (const t of tanks) {
    const n = t.name;
    if (typeof t.pct !== 'number') { out.push({ lvl: 'info', msg: n + ': waiting for the first reading from the device.' }); continue; }
    if (!t.online) { out.push({ lvl: 'bad', msg: n + ' is offline. Showing the last known reading.' }); continue; }
    if (!t.valid) { out.push({ lvl: 'warn', msg: n + ': sensor fault, the reading may be inaccurate.' }); continue; }
    if (t.pct < TH.critical) out.push({ lvl: 'bad', msg: n + ' level is critical (' + Math.round(t.pct) + '%).' });
    else if (t.pct < TH.low) out.push({ lvl: 'warn', msg: n + ' level is low (' + Math.round(t.pct) + '%). Refill soon.' });
    if (t.valve && t.pct >= TH.overflow) out.push({ lvl: 'warn', msg: n + ': the valve is still open while the tank is nearly full (overflow risk).' });
  }
  return out;
}

function renderAlerts(list) {
  const box = $('alerts');
  box.textContent = '';
  const items = list.length ? list : [{ lvl: 'ok', msg: 'All systems normal.' }];
  for (const a of items) {
    const d = document.createElement('div');
    d.className = 'alert ' + a.lvl;
    d.textContent = a.msg;
    box.appendChild(d);
  }
}

function setPill(cls, text) {
  $('conn').className = 'pill ' + cls;
  $('connText').textContent = text;
}

function renderSummary(alerts) {
  const total = tanks.length;
  const online = tanks.filter((t) => t.online).length;
  const live = tanks.filter((t) => t.online && typeof t.pct === 'number');

  $('sOnline').textContent = online + ' / ' + total;
  $('sOnlineSub').textContent = online === total ? 'All devices reporting' : (total - online) + ' not reporting';

  if (live.length) {
    const avg = live.reduce((a, t) => a + t.pct, 0) / live.length;
    $('sAvg').textContent = Math.round(avg) + '%';
    $('sAvgSub').textContent = 'Across ' + live.length + (live.length === 1 ? ' live tank' : ' live tanks');
  } else {
    $('sAvg').textContent = '--';
    $('sAvgSub').textContent = 'No live data';
  }

  $('sValves').textContent = live.filter((t) => t.valve).length + ' / ' + total;
  $('sAlerts').textContent = alerts.length;
  $('sAlertsSub').textContent = alerts.length ? 'Needs attention' : 'No issues';

  if (online === total && total > 0) setPill('live', 'LIVE');
  else if (online > 0) setPill('part', 'PARTIAL');
  else setPill('off', 'OFFLINE');

  const parts = tanks.filter((t) => typeof t.pct === 'number').map((t) => 'T' + t.id + ' ' + Math.round(t.pct) + '%');
  document.title = (parts.length ? parts.join(' \u00B7 ') + ' | ' : '') + 'AquaTank';
}

/* ---------------- chart ---------------- */
function seriesInRange() {
  const from = Date.now() + serverOffset - RANGES[range];
  const out = {};
  for (const t of tanks) out[t.id] = (history[t.id] || []).filter((p) => p.t >= from);
  return out;
}

function renderLegend() {
  $('legend').innerHTML = tanks
    .map((t, i) => '<span><i style="background:var(--c' + (i + 1) + ')"></i>' + esc(t.name) + '</span>')
    .join('');
}

function renderChartStats(sets) {
  $('cstats').innerHTML = tanks.map((t, i) => {
    const s = sets[t.id] || [];
    let min = '--', avg = '--', max = '--';
    if (s.length) {
      const v = s.map((p) => p.pct);
      min = Math.round(Math.min(...v)) + '%';
      max = Math.round(Math.max(...v)) + '%';
      avg = Math.round(v.reduce((a, b) => a + b, 0) / v.length) + '%';
    }
    return '<div class="cs"><div class="cs-h"><i style="background:var(--c' + (i + 1) + ')"></i>' + esc(t.name) + '</div>' +
      '<div class="cs-g"><div><span>Min</span><b>' + min + '</b></div><div><span>Average</span><b>' + avg +
      '</b></div><div><span>Max</span><b>' + max + '</b></div></div></div>';
  }).join('');
}

function drawChart() {
  if (!tanks.length) return;
  const svg = $('chart'), tip = $('tip');
  const rect = svg.getBoundingClientRect();
  const W = Math.max(rect.width, 280), H = Math.max(rect.height, 220);
  const pad = { l: 40, r: 14, t: 14, b: 30 };
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

  renderLegend();
  const sets = seriesInRange();
  renderChartStats(sets);
  const all = tanks.flatMap((t) => sets[t.id] || []);

  svg.onpointermove = null; svg.onpointerleave = null; svg.onpointercancel = null;
  tip.style.opacity = 0;

  if (all.length < 2) {
    svg.innerHTML = '<text x="' + W / 2 + '" y="' + H / 2 + '" text-anchor="middle" font-size="14" style="fill:var(--muted)">Collecting data...</text>';
    return;
  }

  let t0 = Infinity, t1 = -Infinity;
  for (const p of all) { if (p.t < t0) t0 = p.t; if (p.t > t1) t1 = p.t; }
  if (t1 === t0) t1 = t0 + 1;

  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * plotW;
  const y = (p) => pad.t + (1 - p / 100) * plotH;

  let grid = '';
  [0, 25, 50, 75, 100].forEach((g) => {
    grid += '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + y(g) + '" y2="' + y(g) + '" stroke-width="1" style="stroke:var(--border)"/>';
    grid += '<text x="' + (pad.l - 8) + '" y="' + (y(g) + 4) + '" text-anchor="end" font-size="11" style="fill:var(--muted)">' + g + '%</text>';
  });
  grid += '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + y(TH.low) + '" y2="' + y(TH.low) + '" stroke-width="1" stroke-dasharray="4 4" style="stroke:var(--bad);opacity:.55"/>';

  const nTicks = W >= 520 ? 4 : 3;
  let labels = '';
  for (let i = 0; i < nTicks; i++) {
    const f = i / (nTicks - 1);
    const anchor = i === 0 ? 'start' : i === nTicks - 1 ? 'end' : 'middle';
    labels += '<text x="' + (pad.l + f * plotW) + '" y="' + (H - 8) + '" text-anchor="' + anchor + '" font-size="11" style="fill:var(--muted)">' +
      new Date(t0 + f * (t1 - t0)).toLocaleTimeString([], TIME_FMT) + '</text>';
  }

  let defs = '', lines = '', dots = '';
  tanks.forEach((t, i) => {
    const s = sets[t.id] || [];
    if (s.length < 2) return;
    const c = 'var(--c' + (i + 1) + ')';
    const pts = s.map((p) => x(p.t).toFixed(1) + ',' + y(p.pct).toFixed(1));
    const line = 'M' + pts.join(' L');
    const last = s[s.length - 1];
    const area = line + ' L' + x(last.t).toFixed(1) + ',' + y(0) + ' L' + x(s[0].t).toFixed(1) + ',' + y(0) + ' Z';
    defs += '<linearGradient id="grad' + i + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" style="stop-color:' + c + ';stop-opacity:.25"/>' +
      '<stop offset="100%" style="stop-color:' + c + ';stop-opacity:0"/></linearGradient>';
    lines += '<path d="' + area + '" style="fill:url(#grad' + i + ')"/>' +
      '<path d="' + line + '" fill="none" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" style="stroke:' + c + '"/>';
    dots += '<circle cx="' + x(last.t) + '" cy="' + y(last.pct) + '" r="4.5" stroke-width="2" style="fill:' + c + ';stroke:var(--surface)"/>';
  });

  const hovCircles = tanks.map((t, i) =>
    '<circle id="hov' + i + '" r="5" stroke-width="2" style="display:none;fill:var(--c' + (i + 1) + ');stroke:var(--surface)"/>').join('');

  svg.innerHTML = '<defs>' + defs + '</defs>' + grid + labels + lines + dots +
    '<line id="guide" y1="' + pad.t + '" y2="' + (H - pad.b) + '" stroke-width="1" stroke-dasharray="3 3" style="display:none;stroke:var(--muted)"/>' + hovCircles;

  const guide = svg.querySelector('#guide');
  const hovs = tanks.map((t, i) => svg.querySelector('#hov' + i));

  svg.onpointermove = (ev) => {
    const r = svg.getBoundingClientRect();
    const raw = (ev.clientX - r.left) * (W / r.width);
    const px = Math.min(Math.max(raw, pad.l), W - pad.r);
    const tx = t0 + ((px - pad.l) / plotW) * (t1 - t0);
    guide.style.display = '';
    guide.setAttribute('x1', px); guide.setAttribute('x2', px);

    let rows = '', stamp = null;
    tanks.forEach((t, i) => {
      const s = sets[t.id] || [];
      if (!s.length) { hovs[i].style.display = 'none'; return; }
      let best = s[0], bd = Infinity;
      for (const p of s) { const d = Math.abs(p.t - tx); if (d < bd) { bd = d; best = p; } }
      hovs[i].style.display = '';
      hovs[i].setAttribute('cx', x(best.t)); hovs[i].setAttribute('cy', y(best.pct));
      if (stamp === null) stamp = best.t;
      rows += '<div><i style="background:var(--c' + (i + 1) + ')"></i>' + esc(t.name) + ' <b>' + Math.round(best.pct) + '%</b></div>';
    });
    tip.innerHTML = '<span class="tt">' + new Date(stamp !== null ? stamp : tx).toLocaleTimeString([], TIME_FMT) + '</span>' + rows;
    tip.style.left = Math.min(Math.max(px, 70), W - 70) + 'px';
    tip.style.opacity = 1;
  };
  const hide = () => {
    guide.style.display = 'none';
    hovs.forEach((h) => { if (h) h.style.display = 'none'; });
    tip.style.opacity = 0;
  };
  svg.onpointerleave = hide;
  svg.onpointercancel = hide;
}

document.querySelectorAll('#seg button').forEach((b) => {
  b.addEventListener('click', () => {
    range = b.dataset.r;
    document.querySelectorAll('#seg button').forEach((x) => x.classList.toggle('on', x === b));
    drawChart();
  });
});

/* ---------------- data loops ---------------- */
async function refreshStatus() {
  try {
    const d = await getJSON('/api/status');
    serverOffset = (d.serverTime || Date.now()) - Date.now();
    tanks = (d.tanks || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    renderCards();
    const alerts = computeAlerts();
    renderAlerts(alerts);
    renderSummary(alerts);
    renderInlet();
  } catch (e) {
    setPill('off', 'OFFLINE');
    renderAlerts([{ lvl: 'bad', msg: 'Cannot reach the server. Retrying...' }]);
  }
}

async function refreshHistory() {
  try {
    const h = await getJSON('/api/history');
    history = h && typeof h === 'object' ? h : {};
    renderCards();
    drawChart();
  } catch (e) {}
}

let resizeFrame = null;
window.addEventListener('resize', () => {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(drawChart);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { refreshStatus(); refreshHistory(); }
});

(async function init() {
  $('year').textContent = new Date().getFullYear();
  await refreshStatus();
  await refreshHistory();
  setInterval(() => { if (!document.hidden) refreshStatus(); }, 3000);
  setInterval(() => { if (!document.hidden) refreshHistory(); }, 60000);
})();
