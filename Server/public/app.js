const $ = (id) => document.getElementById(id);
let history = [];
let lastStatus = null;

$('year').textContent = new Date().getFullYear();

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function levelInfo(p) {
  if (p >= 80) return { text: 'Full', cls: 'ok' };
  if (p >= 50) return { text: 'Good', cls: 'ok' };
  if (p >= 20) return { text: 'Moderate', cls: 'warn' };
  return { text: 'Low, refill needed', cls: 'bad' };
}

function timeAgo(sec) {
  if (sec < 60) return sec + 's ago';
  if (sec < 3600) return Math.floor(sec / 60) + ' min ago';
  return Math.floor(sec / 3600) + ' h ago';
}

function setBanner(kind, msg) {
  const b = $('banner');
  if (!kind) { b.className = 'banner'; return; }
  b.className = 'banner show ' + kind;
  b.textContent = msg;
}

async function refreshStatus() {
  try {
    const d = await getJSON('/api/status');
    lastStatus = d;

    const pill = $('conn');
    pill.className = d.online ? 'pill live' : 'pill';
    $('connText').textContent = d.online ? 'LIVE' : 'OFFLINE';
    $('link').textContent = d.online ? 'Online' : 'Offline';

    if (typeof d.pct === 'number') {
      const p = Math.max(0, Math.min(100, d.pct));
      const info = levelInfo(p);
      $('water').style.height = p + '%';
      $('pct').textContent = p.toFixed(0);
      $('status').textContent = info.text;
      $('status').className = 'tag ' + info.cls;
      document.title = p.toFixed(0) + '% | AquaTank';

      if (!d.online) setBanner('bad', 'The tank device is offline. Showing the last known reading.');
      else if (p < 20) setBanner('warn', 'Water level is low. Refill soon.');
      else setBanner(null);
    } else {
      setBanner('bad', 'No data received from the tank device yet.');
    }

    if (d.loc) $('loc').textContent = d.loc;
    $('valve').textContent = d.valve ? 'Open' : 'Closed';
    $('mode').textContent = 'Mode: ' + (d.mode || '--');
    $('sensor').textContent = d.valid ? 'Healthy' : 'Fault';
    $('age').textContent = d.ageSec != null ? timeAgo(d.ageSec) : '--';
    $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    $('conn').className = 'pill';
    $('connText').textContent = 'OFFLINE';
    $('link').textContent = 'Offline';
    setBanner('bad', 'Cannot reach the server. Retrying...');
  }
}

function updateStats() {
  if (!history.length) return;
  const v = history.map((p) => p.pct);
  const min = Math.min(...v), max = Math.max(...v);
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  $('min').textContent = min.toFixed(0) + '%';
  $('max').textContent = max.toFixed(0) + '%';
  $('avg').textContent = avg.toFixed(0) + '%';

  const ref = history[Math.max(0, history.length - 11)].pct;
  const diff = v[v.length - 1] - ref;
  let t = 'Stable';
  if (diff > 2) t = 'Rising (filling)';
  else if (diff < -2) t = 'Falling (in use)';
  $('trend').textContent = 'Trend: ' + t;
}

function drawChart() {
  const svg = $('chart');
  const W = svg.clientWidth || 600, H = 260;
  const pad = { l: 38, r: 12, t: 12, b: 28 };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  if (history.length < 2) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="currentColor" opacity=".5" font-size="14">Collecting data...</text>`;
    return;
  }

  const t0 = history[0].t, t1 = history[history.length - 1].t;
  const span = Math.max(t1 - t0, 1);
  const x = (t) => pad.l + ((t - t0) / span) * (W - pad.l - pad.r);
  const y = (p) => pad.t + (1 - p / 100) * (H - pad.t - pad.b);

  let grid = '';
  [0, 25, 50, 75, 100].forEach((g) => {
    grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(g)}" y2="${y(g)}" stroke="var(--border)" stroke-width="1"/>`;
    grid += `<text x="${pad.l - 8}" y="${y(g) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${g}%</text>`;
  });

  const fmt = { hour: '2-digit', minute: '2-digit' };
  const labels = [0, 0.5, 1].map((f) => {
    const t = t0 + span * f;
    const anchor = f === 0 ? 'start' : f === 1 ? 'end' : 'middle';
    return `<text x="${x(t)}" y="${H - 8}" text-anchor="${anchor}" font-size="11" fill="var(--muted)">${new Date(t).toLocaleTimeString([], fmt)}</text>`;
  }).join('');

  const pts = history.map((p) => `${x(p.t).toFixed(1)},${y(p.pct).toFixed(1)}`);
  const line = 'M' + pts.join(' L');
  const area = `${line} L${x(t1).toFixed(1)},${y(0)} L${x(t0).toFixed(1)},${y(0)} Z`;
  const last = history[history.length - 1];

  svg.innerHTML = `
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--brand-2)" stop-opacity=".45"/>
      <stop offset="100%" stop-color="var(--brand-2)" stop-opacity="0"/></linearGradient></defs>
    ${grid}${labels}
    <path d="${area}" fill="url(#g)"/>
    <path d="${line}" fill="none" stroke="var(--brand)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(last.t)}" cy="${y(last.pct)}" r="5" fill="var(--brand)" stroke="var(--surface)" stroke-width="2"/>
    <circle id="hov" r="5" fill="var(--brand)" stroke="var(--surface)" stroke-width="2" style="display:none"/>`;

  const tip = $('tip'), hov = svg.querySelector('#hov');
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
    let best = history[0], bd = Infinity;
    history.forEach((p) => { const d = Math.abs(x(p.t) - px); if (d < bd) { bd = d; best = p; } });
    hov.style.display = 'block';
    hov.setAttribute('cx', x(best.t)); hov.setAttribute('cy', y(best.pct));
    tip.textContent = best.pct.toFixed(0) + '% at ' + new Date(best.t).toLocaleTimeString([], fmt);
    tip.style.left = x(best.t) + 'px'; tip.style.top = y(best.pct) + 'px'; tip.style.opacity = 1;
  };
  const leave = () => { hov.style.display = 'none'; tip.style.opacity = 0; };
  svg.onpointermove = move; svg.onpointerleave = leave; svg.ontouchend = leave;
}

async function refreshHistory() {
  try {
    history = await getJSON('/api/history');
    updateStats();
    drawChart();
  } catch (e) {}
}

window.addEventListener('resize', drawChart);
refreshStatus();
refreshHistory();
setInterval(refreshStatus, 3000);
setInterval(refreshHistory, 60000);
