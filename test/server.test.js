// Startet den Server ohne MeshMonitor (Adresse ins Leere) und prüft Absicherungen von außen: node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function start(extra = {}) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: { PATH: process.env.PATH, MM_URL: 'http://127.0.0.1:9', MM_TOKEN: 'test', APP_PASSWORD: 'richtig-1234', SESSION_SECRET: 'a'.repeat(64), BIND_ADDR: '127.0.0.1', HOST_PORT: String(port), ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  return { port, proc, log: () => log, url: (p) => `http://127.0.0.1:${port}${p}` };
}
// Roh-Anfrage, damit der Pfad unverändert ankommt (fetch würde ../ wegnormalisieren)
const raw = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject);
});
const login = (s, pw, headers = {}) => fetch(s.url('/api/login'), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url(''), ...headers }, body: JSON.stringify({ password: pw }) });

test('Server: Absicherungen', async (t) => {
  const s = await start();
  t.after(() => s.proc.kill());

  await t.test('kaputtes Sprach-Cookie: Seite kommt, Server läuft weiter', async () => {
    const r = await raw(s.port, '/', { Cookie: 'ml_lang=%E0%A4%A' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(s.proc.exitCode, null, s.log());
    assert.strictEqual((await fetch(s.url('/'))).status, 200);
  });

  await t.test('Pfad-Tricks geben nie Dateien außerhalb von public/', async () => {
    for (const p of ['/../server/server.js', '/%2e%2e/server/server.js', '/..%2f..%2fetc/passwd', '/%2e%2e%2f.env']) {
      const r = await raw(s.port, p);
      assert.ok([400, 403, 404].includes(r.status) || (r.status === 200 && r.body.includes('<html')), `${p}: ${r.status}`);
      assert.ok(!r.body.includes('require(') && !r.body.includes('root:'), p);
    }
  });

  await t.test('ohne gültige Sitzung kein API-Zugriff, auch nicht mit gefälschtem Cookie', async () => {
    assert.strictEqual((await fetch(s.url('/api/bootstrap'))).status, 401);
    const fake = `mc_session=${encodeURIComponent(`${Date.now() + 86400000}.${'0'.repeat(64)}`)}`;
    assert.strictEqual((await fetch(s.url('/api/bootstrap'), { headers: { Cookie: fake } })).status, 401);
    assert.strictEqual((await fetch(s.url('/api/debug'), { headers: { Cookie: fake } })).status, 401);
  });

  await t.test('Login-Bremse: nach 8 Fehlversuchen von einer Adresse ist Schluss', async () => {
    const ip = { 'cf-connecting-ip': '198.51.100.7' };
    for (let i = 0; i < 8; i++) assert.strictEqual((await login(s, 'falsch', ip)).status, 401);
    assert.strictEqual((await login(s, 'richtig-1234', ip)).status, 429);
    // eine andere Adresse darf weiter (global erst bei 40)
    assert.strictEqual((await login(s, 'richtig-1234', { 'cf-connecting-ip': '198.51.100.8' })).status, 200);
  });
});

test('Server: TRUST_PROXY=0 ignoriert gefälschte Absender-Adressen', async (t) => {
  const s = await start({ TRUST_PROXY: '0' });
  t.after(() => s.proc.kill());
  // Jeder Versuch mit anderer "IP" im Header – zählt trotzdem für die echte Adresse (127.0.0.1)
  for (let i = 0; i < 8; i++) assert.strictEqual((await login(s, 'falsch', { 'cf-connecting-ip': `203.0.113.${i}` })).status, 401);
  assert.strictEqual((await login(s, 'richtig-1234', { 'cf-connecting-ip': '203.0.113.99' })).status, 429);
});
