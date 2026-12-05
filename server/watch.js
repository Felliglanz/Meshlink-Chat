'use strict';
// Repeater-Zustand (Übersicht) und Wächter mit Push.
const { push, tFor } = require('./config');
const { state } = require('./state');
const { asArray, mm, sp, str, toMs } = require('./upstream');
const { pkOf } = require('./nodes');
const { live } = require('./live');
const { repeaterTraffic } = require('./repeaters');
const { repeaterAirtime } = require('./stats');

// ---------------------------------------------------------------- Repeater-Zustand (Übersicht + Wächter)
// Favoriten-Repeater/Room-Server mit letztem Empfang und den neuesten Status-Werten aus MeshMonitor (2 Min. gemerkt)
let healthCache = { key: '', at: 0, data: null, busy: null };
const HEALTH_FIELDS = { battery: ['status_battery_volts', 'battery_volts'], noise: ['status_noise_floor'], uptime: ['status_uptime_secs'], snr: ['status_last_snr'], rssi: ['status_last_rssi'], recv: ['status_packets_recv'] };
async function latestStatus(pk) {
  const since = Date.now() - 2 * 86400000;
  let rows = [];
  for (const id of [`mc:${pk}`, pk]) {
    try { rows = asArray(await mm(`${sp()}/telemetry/${encodeURIComponent(id)}?since=${since}&limit=3000`), 'telemetry'); } catch (e) { if (e.status === 403) throw e; rows = []; }
    if (rows.length) break;
  }
  const out = { ts: null, traffic: repeaterTraffic(rows) };
  for (const r of rows) {
    const type = str(r.telemetryType).replace(/^mc_/, '');
    const v = Number(r.value); const t = toMs(r.timestamp ?? r.createdAt);
    if (!Number.isFinite(v) || !t) continue;
    for (const [k, types] of Object.entries(HEALTH_FIELDS)) {
      if (types.includes(type) && (!out[k] || t > out[k].t)) out[k] = { v, t };
    }
    if (!out.ts || t > out.ts) out.ts = t;
  }
  return out;
}
async function repeaterHealth() {
  const favs = state.nodes.filter((n) => n.fav && (n.type === 2 || n.type === 3) && pkOf(n.id));
  const key = `${state.source?.id}|${favs.map((n) => n.id).join(',')}`;
  if (healthCache.key === key && Date.now() - healthCache.at < (Number(process.env.HEALTH_TTL_MS) || 120000)) return healthCache.data;
  if (healthCache.busy) return healthCache.busy;
  healthCache.busy = (async () => {
    let forbidden = false;
    const list = [];
    for (const n of favs.slice(0, 40)) {
      let st = {};
      if (!forbidden) {
        try { st = await latestStatus(pkOf(n.id)); } catch (e) { if (e.status === 403) forbidden = true; }
      }
      list.push({ id: n.id, name: n.long || n.short || pkOf(n.id).slice(0, 8), type: n.type, lastHeard: n.lastHeard, hops: n.hops, snr: n.snr, status: st });
    }
    const data = { repeaters: list, telemetryForbidden: forbidden, generated: Date.now() };
    healthCache = { key, at: Date.now(), data, busy: null };
    return data;
  })().finally(() => { healthCache.busy = null; });
  return healthCache.busy;
}

// Wächter: Push, wenn ein Favoriten-Repeater zu lange still ist bzw. sein Akku unter die Schwelle fällt,
// und Entwarnung, wenn es wieder passt. Schwellen je Gerät (Push-Abo). Zustand nur im Speicher; die erste
// Prüfung nach dem Start meldet nichts (sonst käme nach jedem Neustart eine Flut für längst bekannte Ausfälle).
const watchState = new Map(); // "endpoint|nodeId|off|bat" -> true
let watchPrimed = false;
const fmtV = (T, v) => `${T.num(v, 2)} V`;
const fmtAgo = (T, ms) => { const h = ms / 3600000; return h < 1 ? T('srv.durMin', { n: Math.round(ms / 60000) }) : h < 48 ? T('srv.durHours', { n: Math.round(h) }) : T('srv.durDays', { n: Math.round(h / 24) }); };
async function watchTick() {
  if (!state.source || state.source.protocol !== 'meshcore') return;
  const subs = push.list().filter((s) => s.watch.on);
  if (!subs.length) { watchPrimed = true; return; }
  const { repeaters } = await repeaterHealth();
  const now = Date.now();
  // Sendezeit der letzten 2 Std. nur holen, wenn ein Gerät sie prüfen will (je Repeater 3 Telemetrie-Abrufe, 2 Min. gemerkt)
  let duty = new Map();
  if (subs.some((x) => x.watch.duty)) {
    try { duty = new Map((await repeaterAirtime(now - 2 * 3600000, now)).repeaters.map((r) => [r.id, r.tx])); } catch (e) { if (e.status !== 403) console.error('[watch] Sendezeit:', e.status || '', e.message); }
  }
  const live = new Set();
  for (const s of subs) {
    const T = tFor(s);
    for (const r of repeaters) {
      const conds = [
        ['off', Boolean(r.lastHeard) && now - r.lastHeard > s.watch.hours * 3600000,
          { title: T('srv.watchSilent', { name: r.name }), body: T('srv.watchSilentBody', { ago: fmtAgo(T, now - r.lastHeard), n: s.watch.hours }) },
          { title: T('srv.watchBack', { name: r.name }), body: T('srv.watchBackBody') }],
      ];
      const bat = r.status?.battery;
      if (s.watch.volts && bat && now - bat.t < 24 * 3600000) {
        const k = `${s.endpoint}|${r.id}|bat`;
        const low = bat.v < s.watch.volts || (watchState.has(k) && bat.v < s.watch.volts + 0.05); // kleiner Puffer gegen Flattern
        conds.push(['bat', low,
          { title: T('srv.batLow', { name: r.name }), body: T('srv.batLowBody', { v: fmtV(T, bat.v), limit: fmtV(T, s.watch.volts) }) },
          { title: T('srv.batOk', { name: r.name }), body: `${fmtV(T, bat.v)}.` }]);
      }
      // Sendezeit über der Schwelle (mind. 30 Min. Messwerte); kleiner Puffer gegen Flattern
      const tx = duty.get(r.id);
      if (s.watch.duty && tx && tx.span >= 1800000) {
        const k = `${s.endpoint}|${r.id}|duty`;
        const high = tx.pct > s.watch.duty || (watchState.has(k) && tx.pct > s.watch.duty - 1);
        const fmtP = (v) => `${T.num(v, v < 10 ? 1 : 0)} %`;
        conds.push(['duty', high,
          { title: T('srv.dutyHigh', { name: r.name }), body: T('srv.dutyHighBody', { pct: fmtP(tx.pct), limit: fmtP(s.watch.duty) }) },
          { title: T('srv.dutyOk', { name: r.name }), body: `${fmtP(tx.pct)}.` }]);
      }
      // Rauschpegel über der Schwelle (neuester Wert, höchstens 6 Std. alt): ein Störer in der Nähe?
      const nz = r.status?.noise;
      if (s.watch.noise && nz && now - nz.t < 6 * 3600000) {
        const k = `${s.endpoint}|${r.id}|noise`;
        const loud = nz.v > s.watch.noise || (watchState.has(k) && nz.v > s.watch.noise - 2);
        conds.push(['noise', loud,
          { title: T('srv.noiseHigh', { name: r.name }), body: T('srv.noiseHighBody', { v: `${T.num(nz.v, 0)} dBm`, limit: `${T.num(s.watch.noise, 0)} dBm` }) },
          { title: T('srv.noiseOk', { name: r.name }), body: `${T.num(nz.v, 0)} dBm.` }]);
      }
      for (const [kind, bad, alarm, clear] of conds) {
        const k = `${s.endpoint}|${r.id}|${kind}`;
        live.add(k);
        if (bad && !watchState.has(k)) {
          watchState.set(k, true);
          if (watchPrimed) console.log(`[watch] ${alarm.title} – ${alarm.body}`);
          if (watchPrimed) push.send({ ...alarm, tag: `watch:${r.id}:${kind}`, conv: null, ts: now }, (x) => x.endpoint !== s.endpoint).catch((e) => console.error('[watch]', e.message));
        } else if (!bad && watchState.has(k)) {
          watchState.delete(k);
          if (watchPrimed) console.log(`[watch] ${clear.title}`);
          if (watchPrimed) push.send({ ...clear, tag: `watch:${r.id}:${kind}`, conv: null, ts: now }, (x) => x.endpoint !== s.endpoint).catch((e) => console.error('[watch]', e.message));
        }
      }
    }
  }
  for (const k of watchState.keys()) if (!live.has(k)) watchState.delete(k); // Gerät/Favorit weg
  watchPrimed = true;
}

module.exports = { repeaterHealth, watchTick };
