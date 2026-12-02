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

test('Server: Einstellungen aus der App', async (t) => {
  const fs = require('node:fs'); const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshlink-test-'));
  let s = await start({ STATE_DIRECTORY: dir });
  t.after(() => { s.proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cookieOf = (r) => (r.headers.get('set-cookie') || '').split(';')[0];
  const call = (p, cookie, body) => fetch(s.url(p), { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: s.url('') }, body: body ? JSON.stringify(body) : undefined });
  const c1 = cookieOf(await login(s, 'richtig-1234'));
  const c2 = cookieOf(await login(s, 'richtig-1234', { 'cf-connecting-ip': '198.51.100.20' }));

  await t.test('gesperrte Werte (MeshMonitor-Adresse, Token, Bind) lassen sich nicht setzen', async () => {
    for (const k of ['mmUrl', 'mmToken', 'host', 'port', 'remoteAdmin']) assert.strictEqual((await call('/api/settings', c1, { values: { [k]: 'x' } })).status, 400, k);
    assert.strictEqual((await call('/api/settings', c1, { values: { pollMs: 50 } })).status, 400);
    const j = await (await call('/api/settings', c1)).json();
    assert.ok(!JSON.stringify(j).includes('test"') || j.fixed.tokenSet === true); // der Token selbst kommt nie zurück
    assert.ok(!('mmToken' in j.fixed));
  });

  await t.test('erlaubter Wert wird gespeichert und gilt nach Neustart', async () => {
    const r = await call('/api/settings', c1, { values: { pollMs: 5000, myName: 'Test Name' } });
    assert.strictEqual(r.status, 200);
    const j = await r.json();
    assert.strictEqual(j.fields.pollMs.value, 5000);
    assert.ok(fs.existsSync(path.join(dir, 'settings.json')));
    assert.strictEqual(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
  });

  await t.test('Passwort ändern: falsches altes abgelehnt, danach gilt nur das neue, andere Geräte sind abgemeldet', async () => {
    assert.strictEqual((await call('/api/settings/password', c1, { old: 'falsch', new: 'neues-passwort' })).status, 403);
    const r = await call('/api/settings/password', c1, { old: 'richtig-1234', new: 'neues-passwort' });
    assert.strictEqual(r.status, 200);
    const c1b = cookieOf(r);
    assert.strictEqual((await call('/api/settings', c1b)).status, 200, 'eigene neue Sitzung gilt');
    assert.strictEqual((await call('/api/settings', c2)).status, 401, 'anderes Gerät abgemeldet');
    assert.strictEqual((await login(s, 'richtig-1234', { 'cf-connecting-ip': '198.51.100.21' })).status, 401, 'altes Passwort gilt nicht mehr');
    assert.strictEqual((await login(s, 'neues-passwort', { 'cf-connecting-ip': '198.51.100.22' })).status, 200);
    assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('neues-passwort'), 'Passwort nie im Klartext');
  });

  await t.test('nach Neustart: Werte und Passwort bleiben', async () => {
    s.proc.kill(); await new Promise((r) => setTimeout(r, 300));
    s = await start({ STATE_DIRECTORY: dir });
    const c = cookieOf(await login(s, 'neues-passwort'));
    const j = await (await call('/api/settings', c)).json();
    assert.strictEqual(j.fields.pollMs.value, 5000);
    assert.strictEqual(j.fields.myName.value, 'Test Name');
    assert.strictEqual(j.ownPassword, true);
    // Alle abmelden: die alte Sitzung gilt danach nicht mehr, die neue schon
    const r = await call('/api/settings/logout-all', c, {});
    assert.strictEqual((await call('/api/settings', c)).status, 401);
    assert.strictEqual((await call('/api/settings', cookieOf(r))).status, 200);
  });
});

test('Server: Protokoll ist lesbar, aber ohne Geheimnisse', async (t) => {
  const s = await start({ MM_TOKEN: 'mm_v1_geheim_123456' });
  t.after(() => s.proc.kill());
  await new Promise((r) => setTimeout(r, 1500)); // ein paar Abruf-Fehler (MeshMonitor gibt es hier nicht) landen im Protokoll
  const r = await login(s, 'richtig-1234');
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  assert.strictEqual((await fetch(s.url('/api/log'))).status, 401, 'nur mit Anmeldung');
  const j = await (await fetch(s.url('/api/log'), { headers: { Cookie: cookie } })).json();
  assert.ok(Array.isArray(j.lines) && j.lines.length > 0);
  assert.strictEqual(j.status.version.split('.').length, 3);
  const all = JSON.stringify(j);
  assert.ok(!all.includes('geheim_123456'), 'Token geschwärzt');
  assert.ok(!all.includes('richtig-1234'), 'Passwort nie im Protokoll');
});

// Mit dem Mock (MeshCore): langsamer Companion und Nochmal-Senden-Sperre – nichts davon darf als Fehler enden
test('Server: langsames Senden und Nochmal-Sperre sind keine Fehler', async (t) => {
  const mockPort = await freePort();
  const mock = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'mock-meshmonitor.js')], {
    env: { PATH: process.env.PATH, MOCK_PROTO: 'meshcore', MOCK_PORT: String(mockPort), MOCK_LIVE: '0', MOCK_INTERVAL: '3600000', MOCK_SLOW_MS: '2500', MOCK_COOLDOWN: '1', MOCK_CH_ANON: '1' },
    stdio: 'ignore',
  });
  t.after(() => mock.kill());
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${mockPort}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const s = await start({ MM_URL: `http://127.0.0.1:${mockPort}`, MM_TOKEN: 'mm_v1_test', SEND_TIMEOUT_MS: '800' });
  t.after(() => s.proc.kill());
  const cookie = ((await login(s, 'richtig-1234')).headers.get('set-cookie') || '').split(';')[0];
  const post = (p, body) => fetch(s.url(p), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url(''), Cookie: cookie }, body: JSON.stringify(body) });
  await fetch(s.url('/api/bootstrap'), { headers: { Cookie: cookie } });

  const slow = await post('/api/send', { text: 'Test #slow', channel: 4 });
  assert.strictEqual(slow.status, 202, 'keine Antwort in der Zeit = vermutlich gesendet, nicht 502');
  assert.strictEqual((await slow.json()).pending, true);

  const sent = await (await post('/api/send', { text: 'Test #noecho', channel: 4 })).json();
  const cool = await post('/api/resend', { id: sent.id });
  assert.strictEqual(cool.status, 429);
  const cj = await cool.json();
  assert.strictEqual(cj.code, 'RESEND_COOLDOWN');
  assert.ok(cj.retryAfter > 0 && cj.retryAfter <= 30, 'Restzeit von MeshMonitor kommt mit');

  // Kanal-Endpunkt verweigert alles (wie MeshMonitor mit API-Token): Statistik geht trotzdem, Hinweis nur einmal
  for (let i = 0; i < 2; i++) assert.strictEqual((await fetch(s.url('/api/stats?days=1'), { headers: { Cookie: cookie } })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  const log = s.log();
  assert.strictEqual(log.split('Kanal-Endpunkt keinen Kanal frei').length - 1, 1, log);
  assert.ok(!/\[send\].*abort|\[mm\].*RESEND_COOLDOWN|\[stats\]/.test(log), log);
});

// DM-Weg: nach langer Pause erst per Flood (Weg zurücksetzen), danach über den gelernten Weg; Flood-Liste immer
test('Server: alter DM-Weg wird vorher zurückgesetzt, Flood-Liste gilt immer', async (t) => {
  const mockPort = await freePort();
  const mock = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'mock-meshmonitor.js')], {
    env: { PATH: process.env.PATH, MOCK_PROTO: 'meshcore', MOCK_PORT: String(mockPort), MOCK_LIVE: '0', MOCK_INTERVAL: '3600000' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let mlog = ''; mock.stdout.on('data', (d) => { mlog += d; });
  t.after(() => mock.kill());
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${mockPort}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const s = await start({ MM_URL: `http://127.0.0.1:${mockPort}`, MM_TOKEN: 'mm_v1_test', POLL_MS: '1000' });
  t.after(() => s.proc.kill());
  const cookie = ((await login(s, 'richtig-1234')).headers.get('set-cookie') || '').split(';')[0];
  const post = (p, body) => fetch(s.url(p), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url(''), Cookie: cookie }, body: JSON.stringify(body) });
  const meta = await (await fetch(s.url('/api/bootstrap'), { headers: { Cookie: cookie } })).json();
  const r2 = meta.nodes.find((n) => n.long === 'R2-D2').id;

  const first = await (await post('/api/send', { text: 'Hallo nach Pause', to: r2 })).json();
  assert.strictEqual(first.flood, 'old', 'keine zugestellte DM in 2 Std. -> per Flood');
  // ACK abwarten (Mock: nach 4 s zugestellt), dann ist der Weg frisch
  for (let i = 0; i < 40 && !/R2-D2: per Flood/.test(s.log()); i++) await new Promise((r) => setTimeout(r, 100));
  let second;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const msgs = (await (await fetch(s.url('/api/bootstrap'), { headers: { Cookie: cookie } })).json()).messages;
    if (msgs.some((m) => m.id === first.id && m.state === 'delivered')) { second = await (await post('/api/send', { text: 'Gleich hinterher', to: r2 })).json(); break; }
  }
  assert.ok(second, 'erste DM wurde zugestellt');
  assert.strictEqual(second.flood, null, 'frischer Weg -> kein Flood');

  const on = await (await post('/api/node/flood', { id: r2, on: true })).json();
  assert.deepStrictEqual(on.floodContacts, [r2.replace(/^mc:/, '')]);
  assert.strictEqual((await (await post('/api/send', { text: 'Immer Flood', to: r2 })).json()).flood, 'list');
  assert.strictEqual((await (await post('/api/send', { text: 'Wieder Flood', to: r2 })).json()).flood, 'list', 'auch direkt danach');
  assert.deepStrictEqual((await (await post('/api/node/flood', { id: r2, on: false })).json()).floodContacts, []);
  assert.ok(mlog.includes('reset') || s.log().includes('per Flood'), 'Weg wurde über MeshMonitor zurückgesetzt');
});

// Statistik-Forensik mit dem Mock: privater Kanal im 10-Min.-Takt (Scope de-nord, 3 Kopien), #bonn erkannt, Namen testen
test('Server: Statistik zeigt fremde Kanäle, Kopien, Takt und prüft Namen', async (t) => {
  const fx = require('../server/forensics');
  const mockPort = await freePort();
  const mock = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'mock-meshmonitor.js')], {
    env: { PATH: process.env.PATH, MOCK_PROTO: 'meshcore', MOCK_PORT: String(mockPort), MOCK_LIVE: '0', MOCK_INTERVAL: '3600000' }, stdio: 'ignore',
  });
  t.after(() => mock.kill());
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${mockPort}/api/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const s = await start({ MM_URL: `http://127.0.0.1:${mockPort}`, MM_TOKEN: 'mm_v1_test' });
  t.after(() => s.proc.kill());
  const cookie = ((await login(s, 'richtig-1234')).headers.get('set-cookie') || '').split(';')[0];
  await fetch(s.url('/api/bootstrap'), { headers: { Cookie: cookie } });
  const from = Date.now() - 20 * 3600000;
  const st = await (await fetch(s.url(`/api/stats?from=${from}&tz=-60`), { headers: { Cookie: cookie } })).json();
  const f = st.packets.fx;
  assert.ok(f && f.uniq < f.total, 'Kopien erkannt');
  const bot = f.chans.find((c) => c.hash === fx.channelHashOf(Buffer.from('8f1e2d3c4b5a69788796a5b4c3d2e1f0', 'hex')));
  assert.ok(bot && !bot.mine && bot.regular, JSON.stringify(bot));
  assert.ok(Math.abs(bot.every - 600000) < 30000);
  assert.strictEqual(bot.scopes[0].scope, 'de-nord');
  assert.ok(Math.abs(bot.rx / bot.n - 3) < 0.1, 'je Paket 3 Empfänge');
  assert.strictEqual(bot.firstHop[0].hash, '5c');
  assert.ok(f.talkers.some((x) => x.kind === 'REQ' && x.src.hash === 'e1' && x.dst.hash === 'b4'), 'Abfrage alle 15 Min.');
  const bonn = f.chans.find((c) => c.guess === 'bonn');
  assert.ok(bonn && /Bonner/.test(bonn.preview || ''), 'häufiger Hashtag-Name automatisch gefunden');
  const lich = fx.channelHashOf(fx.hashtagSecret('#lichtung'));
  const post = (body) => fetch(s.url('/api/stats/channel-guess'), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url(''), Cookie: cookie }, body: JSON.stringify(body) });
  const miss = await (await post({ hash: lich, names: ['wald', 'wiese'] })).json();
  assert.strictEqual(miss.hits.length, 0);
  const hit = await (await post({ hash: lich, names: 'wald, #Lichtung' })).json();
  assert.deepStrictEqual(hit.hits.map((h) => h.name), ['lichtung']);
  assert.strictEqual((await post({ hash: 'xyz', names: ['a'] })).status, 400);
});
