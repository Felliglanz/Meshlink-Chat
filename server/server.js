'use strict';
/*
 * MeshLink Chat – kleine PWA-Chat-Oberfläche für MeshMonitor.
 * Keine npm-Abhängigkeiten. Spricht ausschließlich mit der REST-API von MeshMonitor:
 *   /api/v1/sources/{id}/…           Nodes, Kanäle, Nachrichten, Pakete, Telemetrie, Traceroute
 *   /api/sources/{id}/meshcore/…     MeshCore-Extras (Reaktionen, Scope, Resend, Advert, Kontakte, Rooms)
 * Gespeichert wird nichts außer den Push-Abos (max. 10, siehe push.js) und den Einstellungen aus der App
 * (settings.js); alles andere liegt nur im Speicher.
 */
// Aufbau: config (Einstellungen), upstream (MeshMonitor), state (Zustand), poll (Abgleich), die Fach-Module
// (nodes, dms, msgs, live, stats, repeaters, watch, ask, netch) und routes/ (die /api-Routen nach Thema).
const http = require('node:http');
require('./log'); // zuerst: fängt die Konsole für das Protokoll ab
const i18n = require('./i18n');
const { VERSION, cfg } = require('./config');
const { clients, state } = require('./state');
const { heardFor, ownChannelMsgs } = require('./nodes');
const { APP_VERSION, send, serveStatic } = require('./http');
const { watchTick } = require('./watch');
const { resolveSource, msgCaps, refreshMeta, pollMessages, schedule } = require('./poll');
const { probe } = require('./probe');
const { handleApi } = require('./routes');

// ---------------------------------------------------------------- Start

// Sprache der Konsolen-Ausgaben (Verbindungstest, Start-Warnungen): MESHLINK_LANG, sonst die Systemsprache, sonst Englisch
const C = i18n.translator(i18n.match(process.env.MESHLINK_LANG) || i18n.match(String(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').split(/[._@]/)[0].replace('_', '-')) || i18n.DEFAULT);
if (process.argv.includes('--check')) {
  // Kurzer Verbindungstest für install.sh
  (async () => {
    try {
      await resolveSource();
      await refreshMeta();
      await pollMessages();
      console.log(`  ✔ ${C('cli.connected', { v: VERSION, url: cfg.mmUrl })}`);
      console.log(`  ✔ ${C('cli.source', { name: state.source.name, id: state.source.id, proto: state.source.protocol })}`);
      console.log(`  ✔ ${C('cli.counts', { ch: state.channels.length, nodes: state.nodes.length, msgs: state.msgs.size })}`);
      console.log(state.me ? `  ✔ ${C('cli.me', { id: state.me })}` : `  ⚠ ${C('cli.noMe')}`);
      const caps = msgCaps();
      console.log(`  ${state.mmVersion ? '✔' : '⚠'} ${C('cli.version', { v: state.mmVersion || C('common.unknown'), dm: caps.dm, ch: caps.channel })}`);
      if (state.source.protocol === 'meshcore') {
        const own = ownChannelMsgs().filter((m) => m.ts > Date.now() - 6 * 3600000);
        for (const m of own.slice(-3)) {
          const h = heardFor(m.id);
          console.log(`  📡 „${m.text.slice(0, 28)}“ → ${C('cli.heard', { n: h.length })}${h.length ? ': ' + h.map((r) => `${r.name || '#' + r.hash}${r.snr != null ? ` (${r.snr})` : ''}`).join(', ') : ''}`);
        }
        const inc = [...state.msgs.values()].map((e) => e.msg).filter((m) => !m.mine && !m.reaction);
        const withRoute = inc.filter((m) => m.route);
        console.log(`  ↳ ${C('cli.routes', { k: withRoute.length, n: inc.length })}`);
        for (const m of withRoute.slice(-3)) {
          console.log(`  ↳ ${C(m.dm ? 'cli.dmFrom' : 'cli.chFrom', { name: m.name || m.from.slice(0, 11) })}: ${m.route.hops.length ? m.route.hops.map((x) => x.name || '#' + x.hash).join(' › ') : m.route.route === 'DIRECT' ? C('cli.fixedRoute') : C('common.direct')}`);
        }
      }
      process.exit(0);
    } catch (e) {
      console.error(`  ✘ ${C('common.error', { msg: e.message })}${e.status ? ` (HTTP ${e.status})` : ''}`);
      if (e.status === 401) console.error(`    → ${C('cli.checkToken')}`);
      if (e.status === 403) console.error(`    → ${C('cli.needPerms')}`);
      if (!e.status) console.error(`    → ${C('cli.checkUrl')}`);
      process.exit(1);
    }
  })();
} else if (process.argv.includes('--probe')) {
  probe().then((r) => { process.stdout.write(JSON.stringify(r, null, 2) + '\n', () => process.exit(0)); })
    .catch((e) => { console.error(e); process.exit(1); });
} else {
  if (!cfg.mmToken) console.warn(C('cli.noToken'));
  if (!cfg.password || cfg.password.length < 8) {
    console.error(C('cli.noPassword'));
    process.exit(1);
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/healthz') return send(res, 200, { ok: true, upstream: state.connected, version: VERSION, build: APP_VERSION });
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' });
      return serveStatic(req, res, url);
    } catch (e) {
      console.error('[http]', e);
      // 401 bedeutet für die App „abgemeldet“ – Fehler von MeshMonitor deshalb nie als 401 durchreichen
      if (!res.headersSent) send(res, e.status === 401 ? 502 : e.status || 500, { error: e.message });
    }
  });
  server.listen(cfg.port, cfg.host, () => {
    console.log(`MeshLink Chat ${VERSION} läuft auf ${cfg.host}:${cfg.port} → MeshMonitor ${cfg.mmUrl}`);
    schedule(0);
    // Repeater-Wächter: alle 2 Min. prüfen (nur wenn ein Gerät ihn eingeschaltet hat; sonst kostet das nichts)
    setTimeout(() => watchTick().catch((e) => console.error('[watch]', e.status || '', e.message)), 20000);
    setInterval(() => watchTick().catch((e) => console.error('[watch]', e.status || '', e.message)), Number(process.env.WATCH_MS) || 120000);
  });
  const stop = () => { for (const c of clients) c.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
