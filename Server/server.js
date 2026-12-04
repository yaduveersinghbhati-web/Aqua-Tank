const express = require('express');
const app = express();
app.use(express.json());
app.use(express.static('public'));

const DEVICE_KEY = process.env.DEVICE_KEY;
let latest = null;
let lastSeen = 0;

// Arduino pushes readings here
app.post('/api/device-status', (req, res) => {
  if (!DEVICE_KEY || req.get('x-device-key') !== DEVICE_KEY) return res.sendStatus(403);
  const b = req.body || {};
  latest = {
    pct: Number(b.pct),
    dist: Number(b.dist),
    valid: !!b.valid,
    valve: !!b.valve,
    mode: String(b.mode || ''),
    loc: String(b.loc || '').slice(0, 64)
  };
  lastSeen = Date.now();
  res.sendStatus(200);
});

// Public page reads this (read-only)
app.get('/api/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const online = !!latest && Date.now() - lastSeen < 60000;
  res.json({
    online,
    ageSec: latest ? Math.round((Date.now() - lastSeen) / 1000) : null,
    ...(latest || {})
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Running on port ${PORT}`));
