'use strict';
// Statistik: Pakete, Nachrichten, Sendezeit (Airtime), Erwähnungen.
const path = require('node:path');
const fx = require('./forensics');
const { state } = require('./state');
const { asArray, mcPath, mm, sp, str, toMs, unwrap } = require('./upstream');
const { ECHO_WINDOW_MS, bump, distKm, fetchPackets, nodeById, nodeByName, pkOf, posOf, senderName, top } = require('./nodes');
const { live } = require('./live');
const { buildMsg, fetchReactions } = require('./msgs');
const { TRAFFIC_GAP } = require('./repeaters');

// ---------------------------------------------------------------- Statistik (heute, gestern, 7 Tage)
// Wird bei jedem Aufruf aus MeshMonitor berechnet. Im Speicher liegen nur bis zu 3 Paket-Zählungen
// (laufender Zeitraum wird fortgeschrieben, abgeschlossene 10 Min. gemerkt) und das letzte Nachrichten-Ergebnis.


// Zeitraum + Balken: from/to (ms) und die Startzeitpunkte der Balken (Stunden oder Tage, vom Gerät berechnet,
// damit Mitternacht und Sommerzeit zur Zeitzone des Geräts passen).
function bucketOf(starts, t) {
  let i = 0;
  while (i + 1 < starts.length && t >= starts[i + 1]) i++;
  return i;
}

function newPacketAcc(n) {
  return {
    total: 0, bytes: 0, perBucket: Array(n).fill(0), types: new Map(), routes: new Map(), hopHist: Array(9).fill(0),
    snrN: 0, snrSum: 0, snrMin: null, snrMax: null, rssiN: 0, rssiSum: 0,
    lastHop: new Map(), lastHopSnr: new Map(), relay: new Map(), adverts: 0, advertNodes: new Set(), senders: new Set(),
    farDirect: null, maxHops: null, oldest: null, airMs: 0, airBucket: Array(n).fill(0),
  };
}

// ---------------------------------------------------------------- Sendezeit (Airtime) auf LoRa
// Funkeinstellungen des eigenen Geräts: MeshMonitor zeigt sie in seiner MeshCore-Ansicht (GET …/meshcore/status,
// localNode.radioFreq/Bw/Sf/Cr); die v1-API hat sie nicht. 10 Min. gemerkt; ohne Recht oder ohne Werte: null.
let radioCache = { key: '', at: 0, v: null };
async function radioParams() {
  if (state.source?.protocol !== 'meshcore') return null;
  if (radioCache.key === state.source.id && Date.now() - radioCache.at < 600000) return radioCache.v;
  let v = null;
  try {
    const d = unwrap(await mm(`${mcPath()}/status`, { raw: true })) || {};
    const ln = d.localNode || {};
    const sf = Number(ln.radioSf); const bw = Number(ln.radioBw); let cr = Number(ln.radioCr); const freq = Number(ln.radioFreq);
    if (cr >= 1 && cr <= 4) cr += 4; // 4/5 … 4/8 als 1…4 statt 5…8
    if (sf >= 5 && sf <= 12 && bw > 0 && bw <= 1000 && cr >= 5 && cr <= 8) v = { sf, bw, cr, freq: Number.isFinite(freq) && freq > 0 ? freq : null };
  } catch (e) { if (e.status !== 403 && e.status !== 404) console.error('[airtime] Funkeinstellungen:', e.status || '', e.message); }
  radioCache = { key: state.source.id, at: Date.now(), v };
  return v;
}
// Zeit in der Luft für ein LoRa-Paket (Semtech AN1200.13): expliziter Header, CRC an, Präambel wie MeshCore
// (SF ≤ 8: 32 Symbole, sonst 16 – RadioLibWrappers::preambleLengthForSF), Low-Data-Rate-Optimierung ab 16 ms je Symbol.
function airtimeMs(bytes, r) {
  const tsym = (2 ** r.sf) / (r.bw * 1000) * 1000;
  const de = tsym > 16 ? 1 : 0;
  const pre = (r.sf <= 8 ? 32 : 16) + 4.25;
  const n = 8 + Math.max(Math.ceil((8 * bytes - 4 * r.sf + 28 + 16) / (4 * (r.sf - 2 * de))) * r.cr, 0);
  return (pre + n) * tsym;
}
// Paketlänge auf Funk: aus den Rohdaten, sonst Nutzlast + Kopf + Weg
function packetAirBytes(p) {
  if (typeof p.raw_hex === 'string' && /^[0-9a-f]+$/i.test(p.raw_hex)) return p.raw_hex.length / 2;
  const path = Array.isArray(p.path_hops) ? p.path_hops.reduce((a, h) => a + str(h).length / 2, 0) : 0;
  return (Number(p.payload_size) || 0) + 2 + path;
}

function addPacket(a, p, t, starts, me) {
  a.total++;
  if (a.radio) { const ms = airtimeMs(packetAirBytes(p), a.radio); a.airMs += ms; a.airBucket[bucketOf(starts, t)] += ms; }
  a.bytes += Number(p.payload_size) || 0;
  a.perBucket[bucketOf(starts, t)]++;
  if (a.oldest == null || t < a.oldest) a.oldest = t;
  const type = str(p.payload_type_name) || (p.payload_type != null ? `#${p.payload_type}` : '?');
  bump(a.types, type);
  if (p.route_type_name) bump(a.routes, str(p.route_type_name));
  const path = Array.isArray(p.path_hops) ? p.path_hops.map((x) => str(x).toLowerCase()).filter(Boolean) : [];
  const hops = path.length || Number(p.hop_count) || 0;
  a.hopHist[Math.min(8, hops)]++;
  const snr = p.snr == null ? null : Number(p.snr);
  if (Number.isFinite(snr)) {
    a.snrN++; a.snrSum += snr;
    a.snrMin = a.snrMin == null ? snr : Math.min(a.snrMin, snr);
    a.snrMax = a.snrMax == null ? snr : Math.max(a.snrMax, snr);
  }
  if (p.rssi != null && Number.isFinite(Number(p.rssi))) { a.rssiN++; a.rssiSum += Number(p.rssi); }
  for (const h of path) bump(a.relay, h);
  if (path.length) {
    const last = path[path.length - 1]; // der Repeater, den wir selbst gehört haben
    bump(a.lastHop, last);
    if (Number.isFinite(snr) && a.lastHop.has(last)) a.lastHopSnr.set(last, Math.max(a.lastHopSnr.get(last) ?? -99, snr));
  }
  const spk = str(p.sender_public_key).toLowerCase();
  if ((spk || p.src_hash) && a.senders.size < 5000) a.senders.add(spk || `#${p.src_hash}`);
  if (type === 'ADVERT') { a.adverts++; if (a.advertNodes.size < 5000) a.advertNodes.add(spk || str(p.advert_name)); }
  if (!a.maxHops || hops > a.maxHops.hops) a.maxHops = { hops, type, path: path.slice(0, 64) };
  // Weitester Direktempfang: ohne Repeater gehört und Absender mit bekannter Position
  if (!hops && spk && me) {
    const n = nodeById(`mc:${spk}`);
    const pos = posOf(n);
    if (pos && n.id !== state.me) {
      const km = distKm(me, pos);
      if (!a.farDirect || km > a.farDirect.km) a.farDirect = { id: n.id, name: n.long || n.short || spk.slice(0, 8), km, snr: Number.isFinite(snr) ? snr : null, type };
    }
  }
}

// Wie weit reicht das Paket-Log von MeshMonitor zurück? (ältestes vorhandenes Paket; 5 Min. gemerkt)
let logStart = { key: '', at: 0, ts: null };
async function packetLogStart() {
  if (logStart.key === state.source.id && Date.now() - logStart.at < 300000) return logStart.ts;
  const head = await mm(`${sp()}/packets?limit=1`);
  const total = Number(head?.total);
  let ts = null;
  if (Number.isFinite(total) && total > 0) {
    const last = asArray(await mm(`${sp()}/packets?limit=1&offset=${total - 1}`), 'packets')[0];
    ts = toMs(last?.timestamp);
  }
  logStart = { key: state.source.id, at: Date.now(), ts };
  return ts;
}

// Paket-Zählung. Läuft der Zeitraum bis jetzt, wird nur Neues nachgezählt; abgeschlossene Zeiträume werden
// einmal gezählt und 10 Min. gemerkt. Höchstens 3 Zählungen gleichzeitig im Speicher.
const PACKET_PAGES_MAX = 100; // 100.000 Pakete je Zählung
const packetAccs = new Map(); // key -> {acc, live, lastTs, recent: Map(id->ts), at, busy, truncated}

// Scope-Namen, gegen die die Forensik die Scope-Kennung der Pakete prüft: gespeicherte Regionen, Standard-Scope und
// alle Scope-Namen, die MeshMonitor an Nachrichten gemeldet hat (5 Min. gemerkt)
let scopeNameCache = { key: '', at: 0, names: [] };
async function scopeCandidates() {
  if (scopeNameCache.key === state.source.id && Date.now() - scopeNameCache.at < 300000) return scopeNameCache.names;
  const [def, reg] = await Promise.allSettled([mm(`${mcPath()}/config/default-scope`, { raw: true }), mm(`${mcPath()}/saved-regions`, { raw: true })]);
  const names = [];
  if (def.status === 'fulfilled' && typeof def.value?.scope === 'string') names.push(def.value.scope);
  if (reg.status === 'fulfilled' && Array.isArray(reg.value?.regions)) for (const r of reg.value.regions) names.push(str(r?.name));
  for (const sc of state.scopes.values()) if (sc?.name) names.push(sc.name);
  scopeNameCache = { key: state.source.id, at: Date.now(), names: [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, 40) };
  return scopeNameCache.names;
}

async function packetStats(from, to, starts, radio = null, tzMin = 0) {
  const live = to >= Date.now() - 60000;
  const key = `${state.source.id}|${from}|${live ? 'live' : to}|${starts.join(',')}|${radio ? Object.values(radio).join(',') : '-'}|${tzMin}`;
  let e = packetAccs.get(key);
  if (e && !live && Date.now() - e.at > 600000) { packetAccs.delete(key); e = null; }
  if (!e) {
    e = { acc: Object.assign(newPacketAcc(starts.length), { radio, fx: fx.newForensics(starts.length, tzMin) }), live, lastTs: 0, recent: new Map(), at: Date.now(), busy: null, truncated: false };
    packetAccs.set(key, e);
    while (packetAccs.size > 3) packetAccs.delete(packetAccs.keys().next().value);
  } else if (!live) return e;
  if (e.busy) { await e.busy; return e; }
  e.busy = (async () => {
    const me = posOf(nodeById(state.me));
    const scopeOf = fx.scopeMatcher(await scopeCandidates().catch(() => []));
    const first = !e.lastTs;
    let list;
    if (first) {
      // Neueste zuerst: Pakete nach dem Zeitraum überspringen (bei abgeschlossenen Zeiträumen)
      let skip = 0;
      if (!live) skip = Number((await mm(`${sp()}/packets?since=${to}&limit=1`))?.total) || 0;
      list = [];
      for (let page = 0, offset = skip; page < PACKET_PAGES_MAX; page++) {
        const j = await mm(`${sp()}/packets?since=${from}&limit=1000&offset=${offset}`);
        const arr = asArray(j, 'packets');
        list.push(...arr);
        offset += arr.length;
        if (arr.length < 1000 || (j.total != null && offset >= j.total)) break;
        if (page === PACKET_PAGES_MAX - 1) e.truncated = true;
      }
    } else {
      list = await fetchPackets(e.lastTs - 5000, 5);
    }
    for (const p of list) {
      const t = toMs(p.timestamp);
      if (!t || t < from || t >= to || p.id == null || e.recent.has(p.id)) continue;
      if (live) e.recent.set(p.id, t);
      if (t > e.lastTs && t < Date.now() + 60000) e.lastTs = t;
      addPacket(e.acc, p, t, starts, me);
      fx.addForensics(e.acc.fx, p, t, bucketOf(starts, t), scopeOf);
    }
    if (!e.lastTs) e.lastTs = from + 1; // leer: beim nächsten Mal nur noch Neues
    // Doppelt-Schutz braucht nur die IDs am Rand des letzten Abrufs
    for (const [id, t] of e.recent) if (t < e.lastTs - 15000) e.recent.delete(id);
  })().finally(() => { e.busy = null; });
  await e.busy;
  return e;
}

// Nachrichten-Statistik: wird Seite für Seite zusammengezählt, damit auch ein voller Monat nie komplett im
// Speicher liegt. MeshCore: Kanäle über den Kanal-Endpunkt (blättert zurück, liefert Reaktionen und Scope),
// DMs über v1. Meshtastic bzw. ältere MeshMonitor-Versionen: v1 mit Obergrenze.
function newMsgAgg(starts) {
  return {
    total: 0, channel: 0, dm: 0, mine: 0, received: 0, mentions: 0, reactions: 0,
    perBucket: Array(starts.length).fill(0), truncated: false,
    chans: new Map(), chanBucket: new Map(), senders: new Map(), emojis: new Map(), scopes: new Map(), hashBytes: new Map(), far: new Map(),
    hopSum: 0, hopN: 0, direct: 0, longest: null, longText: null, scopeKnown: 0,
    dmOut: 0, dmOk: 0, dmFail: 0, rttSum: 0, rttN: 0, reach: [], ownBytes: [],
  };
}

function addMsg(g, m, starts, me) {
  if (m.reaction) { g.reactions++; if (m.emoji) bump(g.emojis, m.emoji); return; }
  g.total++;
  g.perBucket[bucketOf(starts, m.ts)]++;
  if (m.dm) g.dm++; else {
    g.channel++; bump(g.chans, m.channel);
    if (!g.chanBucket.has(m.channel) && g.chanBucket.size < 64) g.chanBucket.set(m.channel, Array(starts.length).fill(0));
    const cb = g.chanBucket.get(m.channel); if (cb) cb[bucketOf(starts, m.ts)]++;
  }
  if (m.scope) g.scopeKnown++;
  if (m.scope?.name) bump(g.scopes, `🔒 ${m.scope.name}`);
  else if (m.scope?.code > 0) bump(g.scopes, `🔒 #${m.scope.code.toString(16)}`);
  else if (m.scope?.code === 0 && !m.dm) bump(g.scopes, ''); // '' = ohne Scope (Text macht die App in ihrer Sprache)
  if (m.mine) { g.mine++; addOwnMsg(g, m); return; }
  g.received++;
  if (m.ownOther) return;
  const who = m.name || senderName(m);
  bump(g.senders, who);
  if (!m.dm && [...state.myNames].some((n) => m.text.includes(`@[${n}]`))) g.mentions++;
  const hops = m.route ? m.route.hops.length : m.hops;
  if (hops != null && Number.isFinite(Number(hops))) { g.hopSum += Number(hops); g.hopN++; if (Number(hops) === 0) g.direct++; }
  if (m.route?.bytes) bump(g.hashBytes, m.route.bytes);
  if (m.route?.hops.length && (!g.longest || m.route.hops.length > g.longest.hops)) {
    g.longest = { name: who, ts: m.ts, hops: m.route.hops.length, path: m.route.hops.map((h) => h.name || `#${h.hash}`), points: [m.dm ? { id: m.from, label: who, tag: '✉' } : { name: m.name, label: who, tag: '✉' }, ...m.route.hops.map((h) => ({ hash: h.hash, label: h.name || `#${h.hash}` })), { me: true }] };
  }
  if (!g.longText || m.text.length > g.longText.len) g.longText = { name: who, len: m.text.length, bytes: Buffer.byteLength(m.text) };
  // Weitester Absender: Luftlinie zwischen meinem Node und dem Absender (wenn beide eine Position haben)
  const n = m.dm ? nodeById(m.from) : nodeByName(m.name);
  const pos = posOf(n);
  if (me && pos && !g.far.has(n.id) && g.far.size < 3000) g.far.set(n.id, { id: n.id, name: who, km: distKm(me, pos), hops: hops ?? null });
}

// Eigene Nachricht: Zustellung (DM), Weiterleitung durch Repeater (Kanal) und Größe auf Funk (für die Sendezeit)
function addOwnMsg(g, m) {
  if (state.source.protocol !== 'meshcore') return; // Zustellung, Echos und Funkformat gibt es so nur bei MeshCore
  const resends = (state.resendAt.get(m.id) || []).length;
  const tx = 1 + resends;
  if (g.ownBytes.length < 5000) g.ownBytes.push([ownAirBytes(m), tx]);
  if (m.dm) {
    g.dmOut++;
    const d = state.delivery.get(m.id);
    if (d?.state === 'delivered') { g.dmOk++; if (d.rtt != null) { g.rttSum += d.rtt; g.rttN++; } } else if (d?.state === 'failed') g.dmFail++;
    return;
  }
  if (Date.now() - m.ts < ECHO_WINDOW_MS || g.reach.length >= 5000) return;
  // Bekannt, wenn MeshMonitor heardBy mitliefert (fehlt es, gab es keins – das klärt ownSummary)
  const own = state.chHeard.has(m.id) ? state.chHeard.get(m.id).length : null;
  g.reach.push({ n: Math.max(own ?? -1, m.mmHeard ?? -1), known: own != null || m.mmHeard != null });
}
// Bytes einer eigenen Nachricht auf Funk (MeshCore): Kopf + Weglänge + verschlüsselter Text (auf 16 Byte aufgerundet)
function ownAirBytes(m) {
  const plain = 5 + Buffer.byteLength(m.dm ? m.text : `${m.name || ''}: ${m.text}`); // Zeitstempel + Flags + Text
  const cipher = Math.ceil(plain / 16) * 16;
  return 2 + (m.dm ? 4 : 1) + 2 + cipher; // Kopf/Weg, Ziel+Absender bzw. Kanal-Hash, MAC
}

function ownSummary(g) {
  // MeshMonitor liefert heardBy nur, wenn es etwas gab: kennt es heardBy überhaupt (eine Nachricht hat es), gilt "nichts" als 0
  const mmKnows = g.reach.some((r) => r.known && r.n > 0);
  const reach = g.reach.filter((r) => r.known || mmKnows).map((r) => Math.max(0, r.n));
  return {
    dm: g.dmOut ? { sent: g.dmOut, ok: g.dmOk, failed: g.dmFail, open: g.dmOut - g.dmOk - g.dmFail, rtt: g.rttN ? Math.round(g.rttSum / g.rttN) : null } : null,
    reach: reach.length ? { msgs: g.reach.length, known: reach.length, avg: reach.reduce((a, b) => a + b, 0) / reach.length, zero: reach.filter((n) => !n).length, max: Math.max(...reach) } : null,
    bytes: g.ownBytes,
  };
}
function finishMsgAgg(g, starts, reactionsKnown) {
  const busiest = g.perBucket.reduce((b, v, i) => (v > g.perBucket[b] ? i : b), 0);
  return {
    total: g.total, channel: g.channel, dm: g.dm, mine: g.mine, received: g.received, mentions: g.mentions,
    reactions: reactionsKnown ? g.reactions : null, perBucket: g.perBucket, truncated: g.truncated,
    senders: g.senders.size,
    channels: top(g.chans, 8).map(([index, n]) => ({ index, name: state.channels.find((c) => c.index === index)?.name || '', n, bucket: g.chanBucket.get(index) || null })),
    topSenders: top(g.senders, 8).map(([name, n]) => ({ name, n })),
    emojis: reactionsKnown ? top(g.emojis, 8).map(([e, n]) => ({ e, n })) : [],
    scopes: top(g.scopes, 6).map(([label, n]) => ({ label, n })),
    scopesPartial: g.scopeKnown < g.total * 0.9,
    hashBytes: [1, 2, 3].map((b) => ({ bytes: b, n: g.hashBytes.get(b) || 0 })).filter((x) => x.n),
    hops: g.hopN ? { avg: g.hopSum / g.hopN, direct: g.direct, n: g.hopN } : null,
    busiest: g.total ? { start: starts[busiest], n: g.perBucket[busiest] } : null,
    farthest: [...g.far.values()].sort((a, b) => b.km - a.km).slice(0, 3),
    longest: g.longest, longText: g.longText, hasMyPos: Boolean(posOf(nodeById(state.me))),
    own: ownSummary(g),
  };
}

// Zeile des MeshCore-Kanal-Endpunkts (Manager-Format) -> Nachricht wie aus v1, inkl. Reaktion und Scope
function channelRowToMsg(r, idx) {
  const m = buildMsg({
    id: r.id, fromNodeId: null, fromPublicKey: null, fromName: r.fromName ?? null, toNodeId: '!ffffffff', text: r.text,
    channel: idx, timestamp: r.timestamp, createdAt: r.receivedAt ?? r.timestamp, hopCount: r.hopCount ?? null,
    routePath: r.routePath ?? null, rxSnr: r.snr ?? null, rxRssi: r.rssi ?? null,
  });
  if (!m) return null;
  if (r.reactionEmoji) { m.reaction = true; m.emoji = str(r.reactionEmoji); m.replyId = r.reactionTargetId ?? null; }
  const code = r.scopeCode == null ? null : Number(r.scopeCode);
  if (r.scopeName || code != null) m.scope = { name: str(r.scopeName).trim() || null, code: Number.isFinite(code) ? code : null };
  if (Array.isArray(r.heardBy)) m.mmHeard = r.heardBy.length;
  return m;
}

const CHANNEL_PAGE = 1000;
const CHANNEL_MAX_OFFSET = 50000; // Grenze von MeshMonitor
// Alle Nachrichten eines Kanals im Zeitraum, Seite für Seite (neueste zuerst). true = Grenze erreicht.
async function eachChannelMsg(idx, from, to, cb) {
  for (let offset = 0; ; offset += CHANNEL_PAGE) {
    if (offset > CHANNEL_MAX_OFFSET) return true;
    const j = await mm(`${mcPath()}/messages/channel/${idx}?limit=${CHANNEL_PAGE}&offset=${offset}`, { raw: true, timeout: 30000 });
    const rows = asArray(j, 'messages');
    let older = false;
    for (const r of rows) {
      const m = channelRowToMsg(r, idx);
      if (!m) continue;
      if (m.ts < from) { older = true; continue; }
      if (m.ts < to) cb(m);
    }
    if (older || !rows.length || j?.hasMore === false || rows.length < CHANNEL_PAGE) return false;
  }
}
// Jeden Kanal einzeln abarbeiten. MeshMonitor prüft die Leserechte je Kanal (channel_N): Kanäle ohne Recht
// werden übersprungen statt die ganze Abfrage abzubrechen. Rückgabe: Namen der übersprungenen Kanäle.
// Kein einziger Kanal lesbar: liegt bei Admin-Tokens an MeshMonitor (der Kanal-Endpunkt wertet den API-Token
// nicht aus und sieht einen anonymen Besucher). Dann 6 Std. gar nicht mehr fragen und gleich v1 nehmen.
const CH_ENDPOINT_PAUSE_MS = 6 * 3600000;
let chEndpointOffUntil = 0;
const channelEndpointUsable = () => state.source?.protocol === 'meshcore' && state.channels.length > 0 && Date.now() >= chEndpointOffUntil;
async function eachReadableChannel(fn) {
  const skipped = [];
  for (const c of state.channels) {
    try { await fn(c); } catch (e) {
      if (e.status === 403) { skipped.push(c.name || `#${c.index}`); continue; }
      throw e;
    }
  }
  if (skipped.length && skipped.length === state.channels.length) {
    chEndpointOffUntil = Date.now() + CH_ENDPOINT_PAUSE_MS;
    console.log('[kanäle] MeshMonitor gibt über den Kanal-Endpunkt keinen Kanal frei (403) – nutze 6 Std. lang den allgemeinen Nachrichten-Endpunkt. Statistik und Erwähnungen stimmen trotzdem, nur Reaktionen fehlen dort.');
    throw Object.assign(new Error('kein Kanal lesbar'), { status: 403, allChannels: true });
  }
  if (skipped.length) console.log(`[kanäle] ohne Leserecht übersprungen: ${skipped.join(', ')}`);
  return skipped;
}
async function channelMessagesInto(g, idx, from, to, starts, me) {
  if (await eachChannelMsg(idx, from, to, (m) => addMsg(g, m, starts, me))) g.truncated = true;
}

// ---------------------------------------------------------------- Erwähnungen (@[Mein Name]) der letzten Tage
let mentionCache = { key: '', at: 0, data: null };
async function mentionsSince(days) {
  const from = Date.now() - days * 86400000;
  const names = [...state.myNames];
  const key = `${state.source.id}|${days}|${names.join(',')}`;
  if (mentionCache.key === key && Date.now() - mentionCache.at < 30000) return mentionCache.data;
  const hit = (m) => !m.mine && !m.ownOther && !m.reaction && !m.dm && names.some((n) => m.text.includes(`@[${n}]`));
  const found = new Map();
  let truncated = false;
  let skipped = [];
  if (names.length) {
    let viaChannels = false;
    if (channelEndpointUsable()) {
      try {
        skipped = await eachReadableChannel(async (c) => {
          if (await eachChannelMsg(c.index, from, Date.now() + 60000, (m) => { if (hit(m) && found.size < 2000) found.set(m.id, m); })) truncated = true;
        });
        viaChannels = true;
      } catch (e) { if (!e.allChannels) throw e; found.clear(); truncated = false; skipped = []; }
    }
    if (!viaChannels) {
      const raw = asArray(await mm(`${sp()}/messages?limit=5000&since=${state.source.protocol === 'meshcore' ? from : Math.floor(from / 1000)}`, { timeout: 60000 }), 'messages');
      for (const r of raw) { const m = buildMsg(r); if (m && m.ts >= from && hit(m)) found.set(m.id, m); }
      truncated = raw.length >= 5000;
    }
  }
  for (const { msg } of state.msgs.values()) if (msg.ts >= from && hit(msg)) found.set(msg.id, msg); // ganz frische
  const list = [...found.values()].sort((a, b) => b.ts - a.ts).slice(0, 200);
  mentionCache = { key, at: Date.now(), data: { mentions: list, truncated, days, names, skipped } };
  return mentionCache.data;
}

let msgStatCache = { key: '', at: 0, data: null };
async function messageStats(from, to, starts) {
  const live = to >= Date.now() - 60000;
  const key = `${state.source.id}|${from}|${live ? 'live' : to}|${starts.join(',')}`;
  if (msgStatCache.key === key && Date.now() - msgStatCache.at < (live ? 20000 : 600000)) return msgStatCache.data;
  const me = posOf(nodeById(state.me));
  const sinceQ = state.source.protocol === 'meshcore' ? from : Math.floor(from / 1000);
  let g = newMsgAgg(starts);
  let reactionsKnown = false;
  let paged = false;
  let skipped = [];
  let dmSkipped = false;
  if (channelEndpointUsable()) {
    try {
      skipped = await eachReadableChannel((c) => channelMessagesInto(g, c.index, from, to, starts, me));
      // DMs (Reaktionen auf DMs liefert v1 nicht – die sind selten); ohne DM-Leserecht ohne DMs weiter
      try {
        const dms = asArray(await mm(`${sp()}/messages?channel=-1&limit=20000&since=${sinceQ}`, { timeout: 60000 }), 'messages');
        if (dms.length >= 20000) g.truncated = true;
        for (const r of dms) { const m = buildMsg(r); if (m && m.ts >= from && m.ts < to) addMsg(g, m, starts, me); }
      } catch (e) { if (e.status === 403) dmSkipped = true; else throw e; }
      paged = true;
      reactionsKnown = true;
    } catch (e) {
      if (e.status === 401) throw e;
      if (!e.allChannels) console.error('[stats] Kanal-Endpunkt nicht nutzbar, nehme v1:', e.status || '', e.message);
      g = newMsgAgg(starts);
      skipped = [];
      dmSkipped = false;
    }
  }
  if (!paged) {
    const LIMIT = 20000;
    const raw = asArray(await mm(`${sp()}/messages?limit=${LIMIT}&since=${sinceQ}`, { timeout: 60000 }), 'messages');
    if (state.source.protocol === 'meshcore' && live && raw.some((r) => !state.msgs.has(str(r.id)) && !state.scopes.has(str(r.id)))) {
      await fetchReactions(false).catch(() => {});
    }
    const byId = new Map();
    for (const r of raw) { const m = buildMsg(r); if (m && m.ts >= from && m.ts < to) byId.set(m.id, m); }
    for (const { msg } of state.msgs.values()) if (msg.ts >= from && msg.ts < to) byId.set(msg.id, msg);
    for (const m of byId.values()) addMsg(g, m, starts, me);
    g.truncated = raw.length >= LIMIT;
    // Reaktionen liefert v1 nicht; bekannt nur für die zuletzt geladenen Nachrichten
    const loadedFrom = Math.min(...[...state.msgs.values()].map((e) => e.msg.ts));
    reactionsKnown = Number.isFinite(loadedFrom) && loadedFrom <= from;
  }
  const out = { ...finishMsgAgg(g, starts, reactionsKnown), skipped, dmSkipped };
  msgStatCache = { key, at: Date.now(), data: out };
  return out;
}

// Zeitraum aus der Anfrage prüfen: höchstens 8 Tage (Last für MeshMonitor und kleine Geräte), nicht in der
// Zukunft, 1–40 aufsteigende Balken
function parseRange(q) {
  const now = Date.now();
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  let from = Math.floor(Number(q.get('from')));
  let to = Math.floor(Number(q.get('to')));
  if (!Number.isFinite(from)) from = Math.floor(Number(q.get('since'))); // ältere App-Version
  if (!Number.isFinite(from) || from <= 0) from = midnight.getTime();
  if (!Number.isFinite(to) || to > now || to <= from) to = now;
  const MAX_RANGE = 8 * 86400000;
  if (to - from > MAX_RANGE) from = to - MAX_RANGE;
  let starts = String(q.get('b') || '').split(',').map(Number).filter((x) => Number.isFinite(x) && x >= from && x < to);
  starts = [...new Set(starts)].sort((a, b) => a - b).slice(0, 40);
  if (!starts.length || starts[0] !== from) {
    starts = Array.from({ length: Math.min(24, Math.ceil((to - from) / 3600000)) || 1 }, (_, i) => from + i * 3600000);
  }
  return { from, to: Math.max(to, from + 1), starts };
}

// Sendeanteil der Favoriten-Repeater: Jeder MeshCore-Repeater zählt seine Sendezeit (air_time_secs) und Empfangszeit
// (rx_air_time_secs) seit dem Start; MeshMonitor speichert sie als Status-Telemetrie. Zwischen zwei Messungen:
// Zuwachs / Abstand = Anteil. Neustart (Zähler kleiner, Laufzeit kürzer als der Abstand) oder Lücke > 3 Std.:
// dieser Abschnitt zählt nicht. Teilweise im Zeitraum: anteilig. 2 Min. gemerkt.
let airCache = { key: '', at: 0, data: null };
async function telemetryOfType(pk, type, since) {
  for (const id of [`mc:${pk}`, pk]) {
    let rows = [];
    try { rows = asArray(await mm(`${sp()}/telemetry/${encodeURIComponent(id)}?type=mc_${type}&since=${since}&limit=5000`), 'telemetry'); } catch (e) { if (e.status === 403) throw e; }
    rows = rows.filter((r) => str(r.telemetryType).replace(/^mc_/, '') === type);
    if (rows.length) return rows.map((r) => [toMs(r.timestamp ?? r.createdAt), Number(r.value)]).filter(([t, v]) => t && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  }
  return [];
}
function dutyShare(points, uptime, from, to) {
  let air = 0; let span = 0; let peak = null;
  for (let i = 1; i < points.length; i++) {
    const [t0, v0] = points[i - 1]; const [t1, v1] = points[i];
    const dt = t1 - t0;
    if (dt <= 0 || dt > TRAFFIC_GAP || v1 < v0 || (v1 - v0) * 1000 > dt * 1.02) continue; // mehr Sendezeit als Zeit: Messfehler
    const up = uptime.get(t1);
    if (up != null && up * 1000 < dt - 60000) continue;
    const ov = Math.min(t1, to) - Math.max(t0, from);
    if (ov <= 0) continue;
    const f = ov / dt;
    air += (v1 - v0) * 1000 * f; span += ov;
    if (dt >= 600000) { const pct = ((v1 - v0) * 1000 / dt) * 100; if (pct <= 100 && (!peak || pct > peak.pct)) peak = { pct, at: t1 }; }
  }
  return span ? { pct: Math.min(100, (air / span) * 100), span, peak } : null;
}
async function repeaterAirtime(from, to) {
  const favs = state.nodes.filter((n) => n.fav && (n.type === 2 || n.type === 3) && pkOf(n.id)).slice(0, 12);
  const key = `${state.source.id}|${from}|${Math.floor(to / 120000)}|${favs.map((n) => n.id).join(',')}`;
  if (airCache.key === key && Date.now() - airCache.at < 120000) return airCache.data;
  const list = [];
  let forbidden = false;
  for (const n of favs) {
    const pk = pkOf(n.id);
    const row = { id: n.id, name: n.long || n.short || pk.slice(0, 8), type: n.type, tx: null, rx: null };
    if (!forbidden) {
      try {
        const since = from - 3 * 3600000;
        const [tx, rx, up] = await Promise.all(['status_air_time_secs', 'status_rx_air_time_secs', 'status_uptime_secs'].map((t) => telemetryOfType(pk, t, since)));
        const uptime = new Map(up);
        row.tx = dutyShare(tx, uptime, from, to);
        row.rx = dutyShare(rx, uptime, from, to);
        row.last = tx.length ? tx[tx.length - 1][0] : null;
      } catch (e) { if (e.status === 403) forbidden = true; else console.error('[airtime]', n.id, e.status || '', e.message); }
    }
    list.push(row);
  }
  const data = { repeaters: list, forbidden, favs: favs.length };
  airCache = { key, at: Date.now(), data };
  return data;
}

module.exports = { radioParams, airtimeMs, packetAirBytes, packetLogStart, packetAccs, scopeCandidates, packetStats, mentionsSince, messageStats, parseRange, repeaterAirtime };
