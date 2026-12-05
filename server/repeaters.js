'use strict';
// Repeater-Verwaltung (Hintergrund-Aufträge) und Paketverkehr eines Repeaters aus der Telemetrie.
const crypto = require('node:crypto');
const { state } = require('./state');
const { asArray, mm, sp, str, toMs } = require('./upstream');
const { mmErrT, send } = require('./http');

// ---------------------------------------------------------------- Repeater-Verwaltung: Hintergrund-Aufträge
// Nur im Speicher, je Auftrag Ergebnis oder Fehler; nach 5 Min. vergessen. Höchstens 20 gleichzeitig.
const ADMIN_DANGER = /\b(reboot|erase|clkreboot|factory|poweroff|shutdown)\b(?!\.)|\bset\s+prv\.key\b/i; // wie MeshMonitor
const adminJobs = new Map();
function adminJob(fn, T = mmErrT) {
  const now = Date.now();
  for (const [k, j] of adminJobs) if (now - j.at > 5 * 60000) adminJobs.delete(k);
  if ([...adminJobs.values()].filter((j) => j.state === 'run').length >= 20) return null;
  const id = crypto.randomBytes(9).toString('base64url');
  const job = { state: 'run', at: now };
  adminJobs.set(id, job);
  fn().then((result) => Object.assign(job, { state: 'done', result }))
    .catch((e) => {
      // Eigene Zeitgrenze abgelaufen (AbortSignal) oder MeshMonitor meldet 504/REQUEST_TIMEOUT: keine Antwort vom
      // Repeater in der Zeit – der Befehl kann trotzdem noch ankommen (Funk), also kein harter Fehler
      // „404 No status received“ = der Repeater hat auf die Statusabfrage nicht geantwortet – auch nur keine Antwort
      const timeout = e.status === 504 || e.code === 'REQUEST_TIMEOUT' || e.name === 'TimeoutError' || e.name === 'AbortError'
        || (e.status === 404 && /no status received/i.test(e.message));
      if (timeout) console.log('[admin] Repeater hat nicht rechtzeitig geantwortet – kann noch ankommen, erst prüfen, dann nochmal');
      else console.error('[admin]', e.status || '', e.code || '', e.message);
      Object.assign(job, { state: 'error', error: e.status === 401 ? T('srv.tokenRejected') : timeout ? T('adm.timeout') : e.message, code: timeout ? 'CLI_TIMEOUT' : e.code || (e.status === 403 ? 'FORBIDDEN' : null) });
    });
  return id;
}
function startAdminJob(res, T, fn) {
  const job = adminJob(fn, T);
  return job ? send(res, 202, { job }) : send(res, 429, { error: T('srv.adminBusy') });
}
// Status eines Repeaters (MeshMonitor admin/status) in dieselben Namen wie die Status-Telemetrie
function adminStatusValues(st) {
  const map = { uptimeSecs: 'status_uptime_secs', noiseFloor: 'status_noise_floor', lastRssi: 'status_last_rssi', lastSnr: 'status_last_snr',
    airTimeSecs: 'status_air_time_secs', rxAirTimeSecs: 'status_rx_air_time_secs', packetsRecv: 'status_packets_recv', packetsSent: 'status_packets_sent',
    recvFlood: 'status_recv_flood', recvDirect: 'status_recv_direct', sentFlood: 'status_sent_flood', sentDirect: 'status_sent_direct',
    floodDups: 'status_flood_dups', directDups: 'status_direct_dups', queueLen: 'status_queue_len', errors: 'status_errors', recvErrors: 'status_recv_errors' };
  const out = {};
  if (Number.isFinite(Number(st.batteryMv)) && st.batteryMv != null) out.status_battery_volts = Number(st.batteryMv) / 1000;
  for (const [k, v] of Object.entries(map)) if (st[k] != null && Number.isFinite(Number(st[k]))) out[v] = Number(st[k]);
  return out;
}

const TRAFFIC_GAP = 3 * 3600000;
function trafficSeries(points, uptime) {
  const s = [];
  let c = 0;
  for (let i = 0; i < points.length; i++) {
    const [t, v] = points[i];
    if (!i) { s.push({ t, c: 0, reset: false, gap: false }); continue; }
    const [pt, pv] = points[i - 1];
    if (t <= pt) continue;
    const up = uptime.get(t);
    const reset = v < pv || (up != null && up * 1000 < t - pt - 60000);
    c += reset ? v : v - pv;
    s.push({ t, c, reset, gap: t - pt > TRAFFIC_GAP });
  }
  return s;
}
// Zählerstand zum Zeitpunkt t; null, wenn t nicht sicher abgedeckt ist (vor der ersten / nach der letzten Messung, in einer Lücke)
function trafficAt(s, t) {
  if (!s.length || t < s[0].t || t > s[s.length - 1].t) return null;
  let lo = 0; let hi = s.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].t <= t) lo = mid; else hi = mid; }
  const a = s[lo]; const b = s[hi];
  if (t === a.t) return a.c;
  if (t === b.t) return b.c;
  if (b.gap || b.reset) return null;
  return a.c + ((b.c - a.c) * (t - a.t)) / (b.t - a.t);
}
function trafficDelta(s, t1, t2) {
  const a = trafficAt(s, t1); const b = trafficAt(s, t2);
  if (a == null || b == null) return null;
  return { n: Math.round(b - a), lower: s.some((x) => x.reset && x.t > t1 && x.t <= t2) };
}
// rows = Telemetrie-Zeilen; bounds = Tagesanfänge in der Zeitzone des Geräts (optional) -> Pakete je Tag
function repeaterTraffic(rows, bounds = []) {
  const pts = { recv: [], sent: [] };
  const uptime = new Map();
  for (const r of rows) {
    const type = str(r.telemetryType).replace(/^mc_/, '');
    const v = Number(r.value); const t = toMs(r.timestamp ?? r.createdAt);
    if (!Number.isFinite(v) || !t) continue;
    if (type === 'status_packets_recv') pts.recv.push([t, v]);
    else if (type === 'status_packets_sent') pts.sent.push([t, v]);
    else if (type === 'status_uptime_secs') uptime.set(t, v);
  }
  const now = Date.now();
  const out = {};
  for (const [k, list] of Object.entries(pts)) {
    if (list.length < 2) continue;
    list.sort((a, b) => a[0] - b[0]);
    const s = trafficSeries(list, uptime);
    const last = s[s.length - 1];
    // Aktuell pro Stunde: jüngster sauberer Abschnitt von mind. 5 Min. (mehrere Messungen dürfen zusammenkommen)
    let hour = null;
    if (now - last.t <= TRAFFIC_GAP) {
      for (let i = s.length - 2; i >= 0; i--) {
        if (s[i + 1].gap || s[i + 1].reset) break;
        const span = last.t - s[i].t;
        if (span >= 300000) { hour = { n: Math.round(((last.c - s[i].c) / span) * 3600000), span, at: last.t }; break; }
      }
    }
    const day = trafficDelta(s, last.t - 86400000, last.t);
    const days = bounds.map((b0, i) => {
      const end = Math.min(bounds[i + 1] ?? now, last.t);
      if (end <= b0) return null;
      const d = trafficDelta(s, b0, end);
      return d && { ...d, partial: end < (bounds[i + 1] ?? b0 + 86400000) };
    });
    out[k] = { hour, day: day && { ...day, at: last.t }, days, samples: s.length, first: s[0].t, last: last.t };
  }
  return Object.keys(out).length ? out : null;
}

// Telemetrie eines Nodes als Zeitreihen je Typ (auf ~240 Punkte verdichtet)
async function nodeTelemetry(pk, days, bounds = []) {
  const since = Date.now() - days * 86400000;
  // Für den Paketverkehr mind. 26 Std. und ab dem ersten Tagesanfang holen (der Verlauf zeigt trotzdem nur "days")
  const from = Math.min(since, Date.now() - 26 * 3600000, ...bounds);
  let rows = [];
  for (const id of [`mc:${pk}`, pk]) {
    try { rows = asArray(await mm(`${sp()}/telemetry/${encodeURIComponent(id)}?since=${from}&limit=5000`), 'telemetry'); } catch (e) { if (e.status === 403) throw e; rows = []; }
    if (rows.length) break;
  }
  const series = {};
  for (const r of rows) {
    const type = str(r.telemetryType).replace(/^mc_/, '');
    const v = Number(r.value);
    const t = toMs(r.timestamp ?? r.createdAt);
    if (!type || !Number.isFinite(v) || !t || t < since) continue;
    (series[type] ||= { unit: r.unit || null, points: [] }).points.push([t, v]);
  }
  for (const s of Object.values(series)) {
    s.points.sort((a, b) => a[0] - b[0]);
    if (s.points.length > 240) {
      const last = s.points[s.points.length - 1];
      const step = s.points.length / 240;
      s.points = Array.from({ length: 239 }, (_, i) => s.points[Math.floor(i * step)]).concat([last]);
    }
    s.last = s.points[s.points.length - 1];
  }
  return { series, traffic: repeaterTraffic(rows, bounds) };
}

module.exports = { ADMIN_DANGER, adminJobs, startAdminJob, adminStatusValues, TRAFFIC_GAP, repeaterTraffic, nodeTelemetry };
