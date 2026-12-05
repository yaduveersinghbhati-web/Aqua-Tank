const express = require('express');
const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(express.static('public', { maxAge: '1m' }));

const DEVICE_KEY = process.env.DEVICE_KEY;
const OFFLINE_MS = 60000;
const HISTORY_MAX = 720;        // 12 hours at one point per minute
const HISTORY_GAP_MS = 60000;

// Tank names can be changed in Render's environment variables
const TANK_NAMES = {
  '1': process.env.TANK1_NAME || 'Tank 1',
  '2': process.env.TANK2_NAME || 'Tank 2'
};

const tanks = new Map();
for (const id of Object.keys(TANK_NAMES)) {
  tanks.set(id, { latest: null, lastSeen: 0, command: { mode: 'auto' }, history: [] });
}

function isDevice(req) {
  return !!DEVICE_KEY && req.get('x-device-key') === DEVICE_KEY;
}

// A missing tank id means Tank 1, so the existing single-tank sketch keeps working
function tankId(v) {
  const id = String(v === undefined || v === null || v === '' ? '1' : v);
  return tanks.has(id) ? id : null;
}

function record(id, b) {
  const t = tanks.get(id);
  const pct = Math.max(0, Math.min(100, Number(b.pct) || 0));
  const dist = Number(b.dist);

  t.latest = {
    pct,
    dist: Number.isFinite(dist) ? dist : null,
    valid: !!b.valid,
    valve: !!b.valve,
    inlet: typeof b.inlet === 'boolean' ? b.inlet : null,
    mode: String(b.mode || '').slice(0, 10),
    loc: String(b.loc || '').slice(0, 64)
  };
  t.lastSeen = Date.now();

  const last = t.history[t.history.length - 1];
  if (!last || t.lastSeen - last.t >= HISTORY_GAP_MS) {
    t.history.push({ t: t.lastSeen, pct });
    if (t.history.length > HISTORY_MAX) t.history.shift();
  }
}

app.get('/healthz', (req, res) => res.send('ok'));

// Device posts one tank ({ tank: 1, pct, ... }) or both ({ tanks: [ {...}, {...} ] })
app.post('/api/device-status', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  const body = req.body || {};
  const readings = Array.isArray(body.tanks) ? body.tanks : [body];

  let accepted = 0;
  for (const r of readings.slice(0, tanks.size)) {
    if (!r || typeof r !== 'object') continue;
    const id = tankId(r.tank !== undefined ? r.tank : r.id);
    if (!id) continue;
    record(id, r);
    accepted++;
  }
  res.sendStatus(accepted ? 200 : 400);
});

// Device polls the command for one tank: GET /api/command?tank=2
app.get('/api/command', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  const id = tankId(req.query.tank);
  if (!id) return res.sendStatus(400);
  res.set('Cache-Control', 'no-store');
  res.json(tanks.get(id).command);
});

// Or both at once: { "1": { mode }, "2": { mode } }
app.get('/api/commands', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  const out = {};
  for (const [id, t] of tanks) out[id] = t.command;
  res.json(out);
});

// Only the device key holder can change commands; the public page is read-only
app.post('/api/command', (req, res) => {
  if (!isDevice(req)) return res.sendStatus(403);
  const body = req.body || {};
  const id = tankId(body.tank);
  const mode = String(body.mode || '');
  if (!id || !['auto', 'open', 'close'].includes(mode)) return res.sendStatus(400);
  tanks.get(id).command = { mode };
  res.sendStatus(200);
});

app.get('/api/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const now = Date.now();
  const list = [];
  for (const [id, t] of tanks) {
    list.push({
      id,
      name: TANK_NAMES[id],
      online: !!t.latest && now - t.lastSeen < OFFLINE_MS,
      ageSec: t.latest ? Math.round((now - t.lastSeen) / 1000) : null,
      commandMode: t.command.mode,
      ...(t.latest || {})
    });
  }
  res.json({ serverTime: now, tanks: list });
});

app.get('/api/history', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const out = {};
  for (const [id, t] of tanks) out[id] = t.history;
  res.json(out);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Running on port ${PORT}`));
