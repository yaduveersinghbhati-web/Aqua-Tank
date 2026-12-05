const express = require('express');
const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));

// Basic security headers
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(express.static('public', { maxAge: '5m' }));

const DEVICE_KEY = process.env.DEVICE_KEY;

let latest = null;
let lastSeen = 0;
let command = { mode: 'auto' };

const history = [];
const HISTORY_MAX = 720;
const HISTORY_GAP_MS = 60000;

function isDevice(req) {
  return !!DEVICE_KEY && req.get('x-device-key') === DEVICE_KEY;
}

app.get('/healthz', (req, res) => res.send('ok'));

app.post('/api/device-status', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  const b = req.body || {};
  const pct = Math.max(0, Math.min(100, Number(b.pct) || 0));

  latest = {
    pct,
    dist: Number(b.dist),
    valid: !!b.valid,
    valve: !!b.valve,
    mode: String(b.mode || '').slice(0, 10),
    loc: String(b.loc || '').slice(0, 64)
  };
  lastSeen = Date.now();

  const last = history[history.length - 1];
  if (!last || lastSeen - last.t >= HISTORY_GAP_MS) {
    history.push({ t: lastSeen, pct });
    if (history.length > HISTORY_MAX) history.shift();
  }
  res.sendStatus(200);
});

app.get('/api/command', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  res.json(command);
});

// Only the device key holder can change the command; the public page is read-only.
app.post('/api/command', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  const mode = String((req.body || {}).mode || '');
  if (!['auto', 'open', 'close'].includes(mode)) return res.sendStatus(400);
  command = { mode };
  res.sendStatus(200);
});

app.get('/api/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const online = !!latest && Date.now() - lastSeen < 60000;
  res.json({
    online,
    ageSec: latest ? Math.round((Date.now() - lastSeen) / 1000) : null,
    commandMode: command.mode,
    ...(latest || {})
  });
});

app.get('/api/history', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(history);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Running on port ${PORT}`));
