'use strict';
// Direktnachrichten: Kontakt-Wege, Flood-Entscheidung, gehörte Kopien eigener DMs.
const path = require('node:path');
const { floodContacts } = require('./config');
const { broadcast, state } = require('./state');
const { asArray, mcPath, mm, parsePath, sp, str, toMs } = require('./upstream');
const { nameForHash, nodeById, pkOf } = require('./nodes');

// ---------------------------------------------------------------- Node-Hilfen (Karte, Status, Traceroute)

// Kontakt des Companions (mit gespeichertem Pfad). MeshMonitor hat keinen Einzelabruf, nur die Liste
// GET /contacts – bei einem Companion sind das genau die Kontakte auf dem Gerät. 10 s gemerkt (fresh = neu holen).
const contactCache = { key: '', at: 0, list: [] };
async function companionContact(pk, fresh = false) {
  if (fresh || contactCache.key !== state.source.id || Date.now() - contactCache.at > 10000) {
    const list = asArray(await mm(`${mcPath()}/contacts`, { raw: true, timeout: 20000 }), 'contacts');
    Object.assign(contactCache, { key: state.source.id, at: Date.now(), list });
  }
  return contactCache.list.find((c) => str(c.publicKey).toLowerCase() === pk) || null;
}

// Gespeicherter Weg eines Kontakts: Hops (Kennungen), oder flood = kein Weg bekannt
function contactRoute(c) {
  const len = c.pathLen ?? c.path_len ?? c.outPathLen ?? null;
  const hops = parsePath(c.outPath ?? c.out_path) || [];
  return { hops, flood: !hops.length && (len == null || Number(len) < 0 || Number(len) === 255) };
}

// Weg einer zugestellten eigenen DM: Mit dem ACK schickt der Empfänger den Weg zurück, den die Nachricht
// genommen hat; das Gerät speichert ihn als Pfad des Kontakts (MeshMonitor liest ihn ~1,5 s später neu ein).
// Diesen Pfad einmal je DM kurz nach der Zustellung abholen und an der Nachricht merken (nur im Speicher).
const DM_ROUTE_DELAY_MS = 4000;
const DM_ROUTE_MAX_AGE_MS = 15 * 60000;
function scheduleDmRoutes() {
  for (const { msg: m } of state.msgs.values()) {
    if (!m.mine || !m.dm || m.state !== 'delivered' || state.dmRoute.has(m.id) || Date.now() - m.ts > DM_ROUTE_MAX_AGE_MS) continue;
    const pk = pkOf(m.to);
    if (!pk) continue;
    state.dmRoute.set(m.id, null);
    const src = state.source.id;
    setTimeout(() => fetchDmRoute(m.id, pk, src).catch((e) => console.error('[dm-weg]', e.status || '', e.message)), DM_ROUTE_DELAY_MS);
  }
}
async function fetchDmRoute(id, pk, src) {
  if (state.source?.id !== src || !state.msgs.has(id)) return;
  const c = await companionContact(pk, Date.now() - contactCache.at > 3000);
  if (!c) return;
  const { hops, flood } = contactRoute(c);
  const route = { hops: hops.map((h) => ({ hash: h, name: nameForHash(h) })), flood, bytes: hops.length ? Math.max(...hops.map((h) => h.length)) / 2 : null };
  state.dmRoute.set(id, route);
  const e = state.msgs.get(id);
  if (!e) return;
  e.msg.outRoute = route;
  e.sig = JSON.stringify(e.msg);
  broadcast('messages', [e.msg]);
  if (state.dmHeard.has(id)) queueDmEcho(id); // jetzt lässt sich der sendende Repeater eines festen Wegs benennen
}

const DM_PATH_FRESH_MS = 2 * 3600000;
const PATH_RESET_PAUSE_MS = 2 * 60000;
const pathResetAt = new Map(); // pk -> Zeitpunkt
function lastDeliveredDm(pk) {
  let t = 0;
  for (const { msg } of state.msgs.values()) {
    if (!msg.mine || !msg.dm || pkOf(msg.to) !== pk || msg.ts <= t) continue;
    if (state.delivery.get(msg.id)?.state === 'delivered') t = msg.ts;
  }
  return t;
}
// -> null (Weg bleibt) oder 'list' | 'old' (Weg zurückgesetzt)
async function prepareDmPath(pk) {
  if (!pk) return null;
  const always = floodContacts().includes(pk);
  const fresh = Date.now() - lastDeliveredDm(pk) < DM_PATH_FRESH_MS;
  if (!always && fresh) return null;
  if (!always && Date.now() - (pathResetAt.get(pk) || 0) < PATH_RESET_PAUSE_MS) return null;
  try {
    await mm(`/api/sources/${encodeURIComponent(state.source.id)}/meshcore/contacts/${pk}/reset-path`, { raw: true, method: 'POST', body: {}, timeout: 20000 });
    pathResetAt.set(pk, Date.now());
    if (pathResetAt.size > 500) pathResetAt.delete(pathResetAt.keys().next().value);
    const name = nodeById(`mc:${pk}`)?.long || pk.slice(0, 8);
    console.log(`[dm] ${name}: per Flood – ${always ? 'steht auf der Flood-Liste' : 'Weg älter als 2 Std. (keine zugestellte DM)'}`);
    return always ? 'list' : 'old';
  } catch (e) {
    // Ohne Zurücksetzen trotzdem senden (MeshMonitor fällt notfalls selbst auf Flood zurück)
    console.log(`[dm] Weg zurücksetzen ging nicht (${e.status || e.message}) – sende über den gespeicherten Weg`);
    return null;
  }
}

// ---------------------------------------------------------------- Gehörte Kopien eigener DMs (Flood oder fester Weg)
// MeshMonitor (heardBy) liest den Weg jeder gehörten Kopie als "diese Repeater haben sie getragen". Das stimmt bei
// Flood (jeder Repeater hängt sich an). Über einen festen Weg streicht sich aber jeder Repeater vor dem Weitersenden
// selbst aus dem Weg (MeshCore removeSelfFromPath) – die Kopie nennt dann den RESTWEG, und der SNR gehört dem
// Repeater, der gar nicht mehr drinsteht. Darum: die gehörten Kopien im Paket-Log suchen (TXT_MSG, eigener
// Absender-Hash, im Zeitfenster, Weg nur aus Repeatern, die heardBy nennt) und nach Routenart trennen.
// Findet sich nichts (Paket-Log nicht lesbar, schon gelöscht), bleibt die Liste von MeshMonitor (mode = null).
const DM_ECHO_WINDOW_MS = 40000;
function applyDmEcho(m) {
  const ec = state.dmEcho.get(m.id);
  m.heard = ec?.mode ? ec.heard : state.dmHeard.get(m.id) || [];
  m.heardDirect = ec?.mode ? ec.direct : [];
  m.heardMode = ec?.mode || null;
}
const dmEchoQueue = new Set();
let dmEchoBusy = false;
function queueDmEcho(id) {
  const m = state.msgs.get(id)?.msg;
  if (!m?.mine || !m.dm || state.source?.protocol !== 'meshcore' || Date.now() - m.ts > 6 * 3600000) return;
  dmEchoQueue.add(id);
  if (!dmEchoBusy) runDmEchoQueue();
}
async function runDmEchoQueue() {
  dmEchoBusy = true;
  try {
    while (dmEchoQueue.size) {
      const id = dmEchoQueue.values().next().value;
      dmEchoQueue.delete(id);
      try { await classifyDmEcho(id); } catch (e) { if (e.status !== 403) console.error('[dm-echo]', e.status || '', e.message); }
    }
  } finally { dmEchoBusy = false; }
}
// Weg-Abschnitt "rest" im bekannten Weg suchen: der Repeater direkt davor hat die Kopie gesendet
function directVia(route, rest) {
  const hs = (route || []).map((h) => h.hash);
  for (let k = 1; k + rest.length <= hs.length; k++) {
    if (k + rest.length === hs.length && rest.every((h, i) => hs[k + i] === h)) return route[k - 1];
  }
  return null;
}
// Weg, über den die DM rausging: beim Senden gemerkt, sonst der Weg nach dem ACK, sonst der jetzt gespeicherte Weg
async function echoRoute(id, m) {
  const sent = state.dmSentRoute.get(id);
  if (sent?.length) return sent;
  const after = state.dmRoute.get(id)?.hops;
  if (after?.length) return after;
  const pk = pkOf(m.to);
  const c = pk ? await companionContact(pk).catch(() => null) : null;
  const hops = c ? contactRoute(c).hops : [];
  return hops.length ? hops.map((h) => ({ hash: h, name: nameForHash(h) })) : null;
}
async function classifyDmEcho(id) {
  const e = state.msgs.get(id);
  const list = state.dmHeard.get(id) || [];
  const mePk = pkOf(state.me);
  if (!e || !list.length || !mePk) return;
  const m = e.msg;
  const known = new Set(list.map((h) => h.hash));
  const starts = [m.ts, ...(state.resendAt.get(id) || [])];
  const inWin = (t) => starts.some((s) => t >= s - 3000 && t <= s + DM_ECHO_WINDOW_MS);
  const j = await mm(`${sp()}/packets?since=${Math.min(...starts) - 3000}&payload_type=2&limit=500`);
  const src = mePk.slice(0, 2);
  const flood = new Map();
  const direct = new Map();
  const route = await echoRoute(id, m);
  for (const p of asArray(j, 'packets')) {
    const t = toMs(p.timestamp);
    if (!t || !inWin(t)) continue;
    if (p.payload_type_name && p.payload_type_name !== 'TXT_MSG') continue;
    if (p.src_hash != null && str(p.src_hash).toLowerCase() !== src) continue;
    const path = (Array.isArray(p.path_hops) ? p.path_hops : []).map((x) => str(x).toLowerCase()).filter(Boolean);
    if (!path.length || !path.every((h) => known.has(h))) continue;
    const snr = p.snr == null || !Number.isFinite(Number(p.snr)) ? null : Number(p.snr);
    if (/DIRECT/.test(str(p.route_type_name))) {
      const k = path.join(',');
      const d = direct.get(k) || { snr: null, rest: path.map((h) => ({ hash: h, name: nameForHash(h) })), via: null };
      if (snr != null) d.snr = d.snr == null ? snr : Math.max(d.snr, snr);
      const v = directVia(route, path);
      if (v) d.via = { hash: v.hash, name: v.name || nameForHash(v.hash) };
      direct.set(k, d);
    } else {
      path.forEach((h, i) => {
        const x = flood.get(h) || { hash: h, name: nameForHash(h), snr: null, hops: i + 1 };
        x.hops = Math.min(x.hops, i + 1);
        if (i === path.length - 1 && snr != null) x.snr = x.snr == null ? snr : Math.max(x.snr, snr);
        flood.set(h, x);
      });
    }
  }
  const mode = flood.size && direct.size ? 'mixed' : direct.size ? 'direct' : flood.size ? 'flood' : null;
  const heard = [...flood.values()].sort((a, b) => a.hops - b.hops || (b.snr ?? -99) - (a.snr ?? -99));
  const ec = { mode, heard, direct: [...direct.values()].sort((a, b) => (b.snr ?? -99) - (a.snr ?? -99)).slice(0, 8) };
  const before = JSON.stringify(state.dmEcho.get(id) || null);
  if (!mode && !state.dmEcho.has(id)) return; // nichts gefunden: MeshMonitor-Liste bleibt
  state.dmEcho.set(id, ec);
  if (JSON.stringify(ec) === before) return;
  applyDmEcho(m);
  e.sig = JSON.stringify(m);
  broadcast('messages', [m]);
}

module.exports = { contactCache, companionContact, contactRoute, scheduleDmRoutes, pathResetAt, prepareDmPath, applyDmEcho, queueDmEcho };
