'use strict';
// Node-Hilfen: Suchen nach ID/Kennung/Name, Repeater-Echos, Karte, kleine Rechen-Helfer.
const path = require('node:path');
const { state } = require('./state');
const { asArray, mm, sp, str, toMs, unwrap } = require('./upstream');

// ---------------------------------------------------------------- Repeater-Echos ("gehört von")
// Eine gesendete Nachricht wird von Repeatern weitergesendet; unser Gerät hört diese Kopien. MeshMonitor ordnet
// sie selbst zu (Kanal: entschlüsselt und mit "Name: Text" verglichen, auch nach einem Resend) und liefert die
// Liste als heardBy an der Nachricht im MeshCore-Teil der API. MeshLink übernimmt sie, wie sie ist (Position ab 1).
// Echos kommen bis etwa 30 s nach dem Senden bzw. nach jedem Resend; so lange wird öfter nachgesehen.
const ECHO_WINDOW_MS = 40000;
const echoStarts = (m) => [m.ts, ...(state.resendAt.get(m.id) || [])];
// heardBy von MeshMonitor -> Liste wie in der App (Position ab 1, SNR nur beim selbst gehörten Repeater)
function heardList(heardBy) {
  return heardBy.slice(0, 32).map((h) => {
    const hash = str(h?.hash).toLowerCase().slice(0, 16);
    return hash ? { hash, name: str(h.name) || nameForHash(hash) || null, snr: Number.isFinite(Number(h.snr)) && h.snr != null ? Number(h.snr) : null, hops: Number.isFinite(Number(h.hops)) && h.hops != null ? Number(h.hops) + 1 : null } : null;
  }).filter(Boolean).sort((a, b) => (a.hops ?? 99) - (b.hops ?? 99) || (b.snr ?? -99) - (a.snr ?? -99));
}

function nameForHash(h) {
  const rel = state.relays.filter((r) => r.pk.startsWith(h));
  const pref = rel.filter((r) => r.adv === 2 || r.adv === 3 || r.adv == null);
  const pick = pref.length === 1 ? pref[0] : rel.length === 1 ? rel[0] : null;
  return pick ? pick.name || null : null;
}

const pkOf = (id) => { const m = /^(?:mc:)?([0-9a-f]{64})$/i.exec(str(id)); return m ? m[1].toLowerCase() : null; };
function nodeById(id) {
  const k = str(id).toLowerCase();
  return state.nodes.find((n) => n.id.toLowerCase() === k) || null;
}
// Repeater-Hash (Schlüssel-Präfix) -> Node, nur wenn eindeutig (Repeater/Rooms bevorzugt)
// Ein MeshCore-Trace aus der v1-API (ab 4.17.3 als ganze Runde): Zeile i = "Hop i hat seinen Vorgänger gehört",
// die letzte Zeile = "dein Funkgerät hat den letzten Hop gehört". Mit Rückweg (Palindrom a3,7f,ZIEL,7f,a3) wird
// in der Mitte geteilt: angezeigt wird nur der Hinweg, je Strecke SNR hin (snr) und zurück (back).
// null = gehört nicht zu diesem Node.
function traceView(t, pk) {
  const ts = toMs(t.timestamp);
  const rows = (Array.isArray(t.hops) ? t.hops : []).slice().sort((a, c) => (a.index ?? 0) - (c.index ?? 0));
  if (!ts || !rows.length) return null;
  const mePk = pkOf(state.me);
  const hashOf = (h) => str(h.hash || (h.publicKey || '').slice(0, 2)).toLowerCase();
  const isMe = (h) => Boolean(mePk && ((h.publicKey && str(h.publicKey).toLowerCase() === mePk) || (!h.publicKey && hashOf(h) && mePk.startsWith(hashOf(h)))));
  const back = rows.length > 1 && isMe(rows[rows.length - 1]); // Rückkehr zu dir aufgezeichnet
  const path = back ? rows.slice(0, -1) : rows;
  const n = path.length;
  const pal = n >= 3 && n % 2 === 1 && path.every((h, i) => hashOf(h) && hashOf(h) === hashOf(path[n - 1 - i]));
  const out = pal ? path.slice(0, (n + 1) / 2) : path;
  // Ziel: MeshMonitors toNodeId (= Wendepunkt) oder – falls unaufgelöst – der letzte Hop des Hinwegs
  const last = out[out.length - 1];
  const target = pkOf(t.toNodeId) || (last.publicKey ? str(last.publicKey).toLowerCase() : null);
  if (target ? target !== pk : !hashOf(last) || !pk.startsWith(hashOf(last))) return null;
  return {
    ts,
    hops: out.map((h, i) => {
      const nd = (h.publicKey && nodeById(`mc:${str(h.publicKey).toLowerCase()}`)) || nodeForHash(hashOf(h));
      const b = pal && back ? rows[n - i]?.snr : null;
      return { hash: hashOf(h), id: nd?.id || null, name: nd ? nd.long || nd.short : null, snr: h.snr ?? null, back: b ?? null };
    }),
  };
}

function nodeForHash(h) {
  const k = str(h).toLowerCase();
  if (!k) return null;
  const c = state.nodes.filter((n) => n.id.startsWith('mc:') && n.id.slice(3).toLowerCase().startsWith(k));
  const pref = c.filter((n) => n.type === 2 || n.type === 3);
  return pref.length === 1 ? pref[0] : c.length === 1 ? c[0] : null;
}
function nodeByName(name) {
  if (!name) return null;
  const c = state.nodes.filter((n) => n.long === name);
  return c.length === 1 ? c[0] : null;
}
const posOf = (n) => (n && n.lat != null && n.lon != null ? [n.lat, n.lon] : null);

// ---- Weg für eine DM (MeshCore): per Flood, wenn der gespeicherte Weg vermutlich nicht mehr stimmt.
// MeshMonitor versucht eine DM ohne ACK erst 3× über den gespeicherten Weg, dann per Flood – bei einem veralteten
// Weg kostet das Zeit und Airtime. Darum vor dem Senden den Weg zurücksetzen (Companion sendet dann per Flood und
// lernt aus dem ACK den frischen Weg), wenn
//  - der Kontakt auf der Flood-Liste steht (☰ Kontakt → „Immer per Flood“), oder
//  - in den letzten 2 Std. keine DM an ihn zugestellt wurde (✓✓) – der Weg ist dann alt.
// Kurz nach einem Zurücksetzen nicht noch einmal (der Weg ist bis zum nächsten ACK ohnehin leer).
async function mapLinks(days) {
  const since = Date.now() - days * 86400000;
  const byId = new Map(state.nodes.map((n) => [n.id.toLowerCase(), n]));
  const id = (x) => byId.get(str(x).toLowerCase()) || null;
  const memo = new Map();
  const hash = (h) => { if (!memo.has(h)) memo.set(h, nodeForHash(h)); return memo.get(h); };
  const me = id(state.me);
  const links = new Map();
  const add = (a, b, kind, snr = null) => {
    if (!a || !b || a === b || !posOf(a) || !posOf(b)) return;
    const k = `${kind}|${[a.id, b.id].sort().join('|')}`;
    const l = links.get(k) || { kind, a: posOf(a), b: posOf(b), an: a.long || a.short, bn: b.long || b.short, n: 0, snr: null };
    l.n++;
    if (snr != null) l.snr = l.snr == null ? Number(snr) : Math.max(l.snr, Number(snr));
    links.set(k, l);
  };
  for (const { msg: m } of state.msgs.values()) {
    if (m.mine || m.ts < since || !m.route?.hops?.length) continue;
    const seq = [m.dm ? id(m.from) : nodeByName(m.name), ...m.route.hops.map((h) => hash(h.hash)), me];
    for (let i = 0; i < seq.length - 1; i++) add(seq[i], seq[i + 1], 'seen');
  }
  if (state.source?.protocol === 'meshcore') {
    try {
      const items = asArray(unwrap(await mm(`/api/sources/${encodeURIComponent(state.source.id)}/meshcore/neighbors?since=${since}`, { raw: true })), 'items');
      for (const it of Array.isArray(items) ? items.slice(0, 5000) : []) add(id(`mc:${it.publicKey}`), id(`mc:${it.neighborPublicKey}`), 'nb', it.snr);
    } catch (e) { if (e.status !== 403) console.error('[map] Nachbar-Tabellen:', e.status || '', e.message); }
  }
  if (me && state.source?.protocol === 'meshcore') {
    try {
      const d = unwrap(await mm(`${sp()}/network/direct-neighbors?hours=${days * 24}`)) || {};
      for (const v of Object.values(d)) {
        if (v?.publicKey && (toMs(v.lastHeard) || 0) >= since) add(me, id(`mc:${v.publicKey}`), 'direct', v.bestSnr);
      }
    } catch (e) { if (e.status !== 403) console.error('[map] Nachbarn:', e.status || '', e.message); }
  }
  return [...links.values()].slice(0, 2000);
}

// ---------------------------------------------------------------- Paketverkehr eines Repeaters
// Quelle sind die eigenen Zähler des Repeaters aus seiner Status-Telemetrie (packets_recv / packets_sent, seit dem
// Gerätestart). Die Differenz zweier Messungen = Pakete dazwischen; nichts wird aus dem eigenen Empfang geschätzt.
// - Neustart (Zähler kleiner oder Laufzeit kürzer als der Abstand zur letzten Messung): ab dann zählt der neue Stand;
//   was zwischen letzter Messung und Neustart lag, fehlt -> Ergebnis ist ein Mindestwert ("lower").
// - Zwischen zwei Messungen wird gleichmäßig verteilt, aber nur bei höchstens 3 Std. Abstand; über größere Lücken
//   (oder einen Neustart) hinweg gibt es für einen Zeitpunkt keinen Wert -> der Zeitraum bleibt leer statt geraten.
function distKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const bump = (map, k, n = 1) => { if (map.has(k) || map.size < 3000) map.set(k, (map.get(k) || 0) + n); };
const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);
function routeOf(m) {
  if (m.mine) return null;
  // Breite der Repeater-Kennungen im Paket: "a3" = 1 Byte, "a37f" = 2 Byte, "a37f02" = 3 Byte
  if (m.path) return { hops: m.path.map((h) => ({ hash: h, name: nameForHash(h) })), route: null, bytes: Math.max(...m.path.map((h) => h.length)) / 2 };
  if (m.direct) return { hops: [], route: 'DIRECT' };
  if (m.hops === 0) return { hops: [], route: null };
  return null;
}

const heardFor = (id) => state.chHeard.get(id) || [];

const ownChannelMsgs = () => [...state.msgs.values()].map((e) => e.msg).filter((m) => m.mine && !m.dm && m.channel != null && m.channel >= 0);

async function fetchPackets(since, maxPages) {
  const all = [];
  for (let page = 0, offset = 0; page < maxPages; page++) {
    const j = await mm(`${sp()}/packets?since=${since}&limit=1000&offset=${offset}`);
    const arr = asArray(j, 'packets');
    all.push(...arr);
    offset += arr.length;
    if (arr.length < 1000 || (j.total != null && offset >= j.total)) break;
  }
  return all;
}

// MeshCore: empfangene DMs tragen nur ein Schlüssel-Präfix (mc:<12 Hex>), gesendete den vollen Schlüssel.
// Präfix eindeutig auf die volle Node-ID abbilden, damit ein Kontakt nur EINE Unterhaltung hat.
function canonId(id) {
  const m = /^mc:([0-9a-f]{12,63})$/i.exec(id || '');
  if (!m) return id;
  const p = m[1].toLowerCase();
  const hits = (state.pkIndex.get(p.slice(0, 12)) || []).filter((full) => full.slice(3).toLowerCase().startsWith(p));
  return hits.length === 1 ? hits[0] : id;
}

// ---------------------------------------------------------------- Push-Benachrichtigungen
function senderName(m) {
  if (m.name) return m.name;
  const n = state.nodes.find((x) => x.id === m.from);
  return n?.long || n?.short || (m.from || '').replace(/^name:/, '').slice(0, 12) || '?';
}
const EMOJI_ONLY = /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}))(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}|\uFE0F|\u200D){1,16}$/u;

// MeshCore: Die v1-API meldet `delivered` nie als true. Das ACK steht nur im MeshCore-Teil als
// deliveryStatus ('sent' | 'delivered' | 'failed', failed = alle Versuche ohne ACK) plus Laufzeit.
// Wie oft MeshMonitor eine eigene Nachricht schon wiederholt hat und wann zuletzt: Danach richtet die App den Knopf
// „Nochmal“ (Höchstzahl, 30 s Abstand) – auch wenn MeshMonitor selbst automatisch wiederholt hat.
function applyResendMeta(m) {
  const r = m.mine ? state.resendMeta.get(m.id) : null;
  if (!r) return false;
  const before = `${m.mmResends ?? ''}|${m.mmLastResend ?? ''}`;
  m.mmResends = r.n; m.mmLastResend = r.last;
  return before !== `${m.mmResends ?? ''}|${m.mmLastResend ?? ''}`;
}
function applyDelivery(m) {
  const d = m.mine && m.dm ? state.delivery.get(m.id) : null;
  if (!d) return false;
  const before = `${m.state}|${m.rtt ?? ''}`;
  m.state = d.state;
  if (d.rtt != null) m.rtt = d.rtt;
  return before !== `${m.state}|${m.rtt ?? ''}`;
}

module.exports = { ECHO_WINDOW_MS, echoStarts, heardList, nameForHash, pkOf, nodeById, traceView, nodeForHash, nodeByName, posOf, mapLinks, distKm, bump, top, routeOf, heardFor, ownChannelMsgs, fetchPackets, canonId, senderName, applyResendMeta, applyDelivery };
