'use strict';
// Regelmäßiger Abgleich mit MeshMonitor: Quelle, Nodes, Kanäle, Nachrichten, Reaktionen, Push.
const crypto = require('node:crypto');
const { VERSION, cfg, floodContacts, push, tFor } = require('./config');
const { broadcast, clients, setStatus, state } = require('./state');
const { asArray, findMyNode, geo, mm, normChannel, normNode, sp, str, toMs, unwrap } = require('./upstream');
const { ECHO_WINDOW_MS, echoStarts, applyDelivery, applyResendMeta, heardFor, nodeById, pkOf, posOf, senderName } = require('./nodes');
const { APP_VERSION } = require('./http');
const { live } = require('./live');
const { applyDmEcho, companionContact, queueDmEcho, scheduleDmRoutes } = require('./dms');
const { buildMsg, fetchReactions } = require('./msgs');
const { packetAccs } = require('./stats');
const { guessedNames } = require('./netch');

async function resolveSource() {
  const list = asArray(await mm('/sources'), 'sources');
  if (!list.length) throw new Error('MeshMonitor: no sources');
  const wanted = state.activeSourceId || cfg.sourceId;
  const pick = (wanted && list.find((s) => str(s.id) === wanted)) || list.find((s) => s.isPrimary) || list[0];
  state.sources = list.filter((s) => s.enabled !== false).map((s) => ({
    id: str(s.id), name: str(s.name || s.id), primary: Boolean(s.isPrimary),
    protocol: str(s.type ?? s.protocol).toLowerCase().includes('meshcore') ? 'meshcore' : 'meshtastic',
  }));
  const type = str(pick.type ?? pick.protocol).toLowerCase();
  state.otherSources = list.filter((s) => s !== pick && s.enabled !== false).map((s) => ({ id: str(s.id), name: str(s.name || s.id) }));
  state.source = {
    id: str(pick.id),
    name: str(pick.name || pick.id),
    protocol: type.includes('meshcore') ? 'meshcore' : 'meshtastic',
  };
}


// MeshMonitor-Version (für die Nachrichtenlängen). Ältere MeshMonitor nennen sie in /api/health (mit Token),
// neuere dort nicht mehr, dafür offen in /api/status. Erst das eine, dann das andere.
// Selten abfragen (alle 30 Min., solange unbekannt alle 5 Min.); schlägt es fehl, gelten die alten, strengeren Grenzen.
async function refreshMmVersion() {
  if (Date.now() - (state.mmVersionAt || 0) < (state.mmVersion ? 30 : 5) * 60000) return;
  state.mmVersionAt = Date.now();
  for (const path of ['/api/health', '/api/status']) {
    try {
      const v = str((await mm(path, { raw: true, timeout: 5000 }))?.version).slice(0, 40);
      if (/\d+\.\d+\.\d+/.test(v)) { state.mmVersion = v; return; }
    } catch { /* nächsten Weg versuchen */ }
  }
}
const verAtLeast = (v, want) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(str(v));
  if (!m) return false;
  for (let i = 0; i < 3; i++) if (Number(m[i + 1]) !== want[i]) return Number(m[i + 1]) > want[i];
  return true;
};
// Höchstlänge einer Nachricht in Bytes. MeshCore ab MeshMonitor 4.17.3 wie die Firmware: DM 160,
// Kanal 160 − Länge des eigenen Node-Namens − 2 (die Firmware stellt "Name: " davor). Ältere Versionen
// prüfen strenger (150 / 130 / mit Scope 120). MeshMonitor teilt dabei nichts – zu lang wird abgelehnt.
function msgCaps() {
  if (state.source?.protocol !== 'meshcore') return { dm: 200, channel: 200, scoped: 200 };
  if (!verAtLeast(state.mmVersion, [4, 17, 3])) return { dm: 150, channel: 130, scoped: 120 };
  // Name: Node-Name und der aus gesendeten Nachrichten gelernte Absendername – der längste zählt (sicher)
  const meNode = nodeById(state.me) || state.nodes.find((n) => n.local);
  const names = [str(meNode?.long), ...state.myNames].filter(Boolean);
  const nb = names.length ? Math.min(Math.max(...names.map((x) => Buffer.byteLength(x))), 31) : 31;
  const ch = 160 - nb - 2;
  return { dm: 160, channel: ch, scoped: ch };
}

async function refreshMeta() {
  const [nodes, channels, status] = await Promise.allSettled([
    mm(`${sp()}/nodes`),
    mm(`${sp()}/channels`),
    mm(`${sp()}/status`),
    refreshMmVersion(),
  ]);
  if (nodes.status === 'fulfilled') {
    const rawNodes = asArray(nodes.value, 'nodes');
    state.nodes = rawNodes.map(normNode).filter((n) => n.id);
    state.pkIndex = new Map();
    for (const n of state.nodes) {
      const m = /^mc:([0-9a-f]{12})/i.exec(n.id);
      if (!m) continue;
      const k = m[1].toLowerCase();
      if (!state.pkIndex.has(k)) state.pkIndex.set(k, []);
      state.pkIndex.get(k).push(n.id);
    }
    state.relays = rawNodes.filter((n) => n.publicKey).map((n) => ({ pk: str(n.publicKey).toLowerCase(), name: str(n.longName || n.shortName), adv: n.advType ?? null }));
  }
  if (channels.status === 'fulfilled') {
    state.channels = asArray(channels.value, 'channels').map(normChannel).filter(Boolean)
      .filter((c, i, a) => a.findIndex((x) => x.index === c.index) === i)
      .sort((a, b) => a.index - b.index);
  }
  if (!cfg.myNodeId) {
    const local = state.nodes.find((n) => n.local);
    const fromStatus = status.status === 'fulfilled' ? findMyNode(unwrap(status.value)) : '';
    state.me = fromStatus || local?.id || state.me;
  }
  // Eigene Position: In der v1-Knotenliste fehlt sie beim eigenen Node manchmal; die Kontaktliste von MeshMonitor
  // führt den eigenen Node mit der Position aus dem Companion (Geräteeinstellung). Dann diese nehmen.
  if (state.source.protocol === 'meshcore') {
    const meNode = nodeById(state.me) || state.nodes.find((n) => n.local);
    const pk = pkOf(meNode?.id);
    if (meNode && pk && (meNode.lat == null || meNode.lon == null)) {
      try {
        const c = await companionContact(pk);
        const lat = geo(c?.latitude ?? c?.lat, 90); const lon = geo(c?.longitude ?? c?.lon, 180);
        if (lat != null && lon != null) { meNode.lat = lat; meNode.lon = lon; meNode.posFrom = 'device'; }
      } catch { /* Kontaktliste nicht lesbar: ohne eigene Position weiter */ }
    }
  }
  // Protokoll aus Antworten übernehmen, falls vorhanden
  const proto = unwrap(nodes.value ?? {})?.[0]?.protocol;
  if (proto === 'meshcore' || proto === 'meshtastic') state.source.protocol = proto;
  for (const o of state.otherSources) {
    try {
      const list = asArray(await mm(`/sources/${encodeURIComponent(o.id)}/messages?limit=200`), 'messages');
      for (const raw of list) if (raw.fromName && /^sent-/.test(str(raw.id))) state.otherNames.add(str(raw.fromName));
    } catch { /* Quelle evtl. offline */ }
  }
  for (const n of state.myNames) state.otherNames.delete(n);
  state.lastMeta = Date.now();
  const sig = crypto.createHash('sha1').update(JSON.stringify([state.me, state.mmVersion, posOf(nodeById(state.me)), state.channels, state.sources, msgCaps(), [...state.myNames], [...state.otherNames], state.nodes.map((n) => [n.id, n.long, n.short, n.fav])])).digest('hex');
  if (sig !== state.nodesSig) {
    state.nodesSig = sig;
    broadcast('meta', metaPayload());
  }
}

function metaPayload() {
  const mp = posOf(nodeById(state.me) || state.nodes.find((n) => n.local));
  return { version: VERSION, appVersion: APP_VERSION, mmVersion: state.mmVersion || null, caps: msgCaps(), admin: cfg.remoteAdmin, mePos: mp, sources: state.sources, source: state.source, me: state.me, myNames: [...state.myNames], otherNames: [...state.otherNames], otherSources: state.otherSources, nodes: state.nodes.map(({ lat, lon, ...n }) => n), channels: state.channels, floodContacts: floodContacts() };
}

// Nach einem Dienst-Neustart: DMs/Erwähnungen der letzten 3 Minuten nachmelden (sonst gingen sie unter).
const BOOT_TS = Date.now();
const CATCH_UP_MS = 180000;
let catchUp = true;

async function pollMessages() {
  // Alle 5 Min. bzw. beim Start komplett, sonst nur Neues seit dem letzten Stand (-2 Min. Puffer)
  const full = !state.newest || Date.now() - state.lastFull > 300000;
  let q = `limit=${cfg.historyLimit}`;
  if (!full) {
    const since = state.newest - 120000;
    q = `limit=1000&since=${state.source.protocol === 'meshcore' ? since : Math.floor(since / 1000)}`;
  }
  const j = await mm(`${sp()}/messages?${q}`);
  if (full) state.lastFull = Date.now();
  const changed = [];
  const rawList = asArray(j, 'messages');
  // Eigenen Absendernamen lernen (aus Nachrichten, die sicher von uns stammen)
  for (const raw of rawList) {
    if (raw.fromName && ((state.me && raw.fromNodeId === state.me) || /^sent-/.test(str(raw.id)))) state.myNames.add(str(raw.fromName));
  }
  // v1 liefert weder die Zuordnung von Reaktionen noch den Scope einer Nachricht. Beides steht im
  // MeshCore-Teil der API; er wird nur abgerufen, wenn wirklich neue Nachrichten da sind.
  if (state.source.protocol === 'meshcore') {
    const need = full || pendingDms().length || recentOwnDms() || echoOpen() || rawList.some((r) => !state.msgs.has(str(r.id)) && !state.scopes.has(str(r.id)));
    if (need) {
      const res = await fetchReactions(full).catch((e) => { console.error('[react]', e.status || '', e.message); return null; });
      const seen = res?.ids || null;
      if (res?.changed?.length) { for (const m of res.changed) { changed.push(m); if (state.pushReady || (catchUp && m.ts > BOOT_TS - CATCH_UP_MS)) maybePush(m); } }
      // Volles Mesh: eine wartende DM ist schon aus den letzten 200 gerutscht (typisch nach einem Resend Minuten später).
      // Dann tiefer nachsehen (1000, so viele hält MeshMonitor im Speicher) – höchstens alle 15 s, nicht bei jedem Abruf.
      if (seen && !full && Date.now() - (state.deepAt || 0) > 15000 && pendingDms().some((m) => !seen.has(m.id))) {
        state.deepAt = Date.now();
        const deep = await fetchReactions(true).catch((e) => { console.error('[react]', e.status || '', e.message); return null; });
        if (deep?.changed?.length) { for (const m of deep.changed) { changed.push(m); if (state.pushReady || (catchUp && m.ts > BOOT_TS - CATCH_UP_MS)) maybePush(m); } }
      }
    }
  }
  for (const raw of rawList) {
    const created = toMs(raw.createdAt ?? raw.rxTime ?? raw.timestamp);
    if (created && created > state.newest && created < Date.now() + 60000) state.newest = created;
    const m = buildMsg(raw);
    if (!m) continue;
    const sig = JSON.stringify(m);
    const prev = state.msgs.get(m.id);
    if (!prev || prev.sig !== sig) {
      state.msgs.set(m.id, { msg: m, sig });
      changed.push(m);
      if (!prev && (state.pushReady || (catchUp && m.ts > BOOT_TS - CATCH_UP_MS))) maybePush(m);
    }
  }
  // ACK zu einer schon bekannten DM eingetroffen (die Nachricht selbst kommt im Teilabruf nicht noch einmal)
  const seenNow = new Set(changed.map((m) => m.id));
  for (const e of state.msgs.values()) {
    if (seenNow.has(e.msg.id) || !e.msg.mine || !e.msg.dm) continue;
    let upd = applyDelivery(e.msg);
    if (state.dmHeardDirty.has(e.msg.id)) { applyDmEcho(e.msg); upd = true; }
    if (upd) { e.sig = JSON.stringify(e.msg); changed.push(e.msg); }
  }
  for (const id of state.dmHeardDirty) queueDmEcho(id);
  state.dmHeardDirty.clear();
  // Neue Repeater-Echos zu eigenen Kanalnachrichten
  for (const id of state.chHeardDirty) {
    const e = state.msgs.get(id);
    if (!e || seenNow.has(id)) continue;
    e.msg.heard = heardFor(id);
    e.sig = JSON.stringify(e.msg);
    changed.push(e.msg);
  }
  state.chHeardDirty.clear();
  // Wiederholungen laut MeshMonitor geändert (z. B. eigenes automatisches Nochmal-Senden)
  for (const id of state.resendDirty) {
    const e = state.msgs.get(id);
    if (!e || seenNow.has(id) || !applyResendMeta(e.msg)) continue;
    e.sig = JSON.stringify(e.msg);
    changed.push(e.msg);
  }
  state.resendDirty.clear();
  // Speicher begrenzen
  if (state.msgs.size > cfg.historyLimit * 3) {
    const sorted = [...state.msgs.values()].sort((a, b) => a.msg.ts - b.msg.ts);
    for (const e of sorted.slice(0, state.msgs.size - cfg.historyLimit * 2)) state.msgs.delete(e.msg.id);
  }
  // Erst bei vielen Einträgen aufräumen: MeshMonitor liefert heardBy auch für ältere Nachrichten, die nicht (mehr) im
  // Verlauf sind – sofort gelöscht, kämen sie bei jedem Abruf "neu" wieder (Protokoll im Sekundentakt)
  if (state.chHeard.size > 500) for (const id of state.chHeard.keys()) if (!state.msgs.has(id)) state.chHeard.delete(id);
  for (const id of state.resendAt.keys()) if (!state.msgs.has(id)) state.resendAt.delete(id);
  if (state.dmHeard.size > 500) for (const id of state.dmHeard.keys()) if (!state.msgs.has(id)) state.dmHeard.delete(id);
  if (state.dmEcho.size > 500) for (const id of state.dmEcho.keys()) if (!state.msgs.has(id)) state.dmEcho.delete(id);
  if (state.dmRoute.size > 500) for (const id of state.dmRoute.keys()) if (!state.msgs.has(id)) state.dmRoute.delete(id);
  if (state.dmSentRoute.size > 500) for (const id of state.dmSentRoute.keys()) if (!state.msgs.has(id)) state.dmSentRoute.delete(id);
  if (state.source.protocol === 'meshcore') scheduleDmRoutes();
  if (state.reactions.size > 3000) for (const id of state.reactions.keys()) if (!state.msgs.has(id)) state.reactions.delete(id);
  if (state.scopes.size > 3000) for (const id of state.scopes.keys()) if (!state.msgs.has(id)) state.scopes.delete(id);
  if (state.delivery.size > 3000) for (const id of state.delivery.keys()) if (!state.msgs.has(id)) state.delivery.delete(id);
  if (state.resendMeta.size > 3000) for (const id of state.resendMeta.keys()) if (!state.msgs.has(id)) state.resendMeta.delete(id);
  if (changed.length) broadcast('messages', changed);
}


// Eigene DMs, deren ACK noch aussteht -> MeshCore-Teil öfter abfragen: 10 Min. nach dem Senden bzw. nach dem
// letzten Resend. Nach einem Resend auch eine "failed"-DM: MeshMonitor setzt dieselbe ID auf "delivered", sobald
// das ACK des Resends kommt (sonst sähe man es erst beim großen Abgleich alle 5 Min.).
const DELIVERY_WINDOW_MS = 10 * 60000;
const pendingDms = () => {
  const since = Date.now() - DELIVERY_WINDOW_MS;
  return [...state.msgs.values()].map((e) => e.msg).filter((m) => {
    if (!m.mine || !m.dm || m.state === 'delivered') return false;
    const resent = Math.max(0, ...(state.resendAt.get(m.id) || []));
    return resent > since || (m.state !== 'failed' && m.ts > since);
  });
};

// Eigene DM jünger als 2 Min.: "gehört von" kann noch nachkommen, auch wenn das ACK schon da ist
const recentOwnDms = () => [...state.msgs.values()].some((e) => e.msg.mine && e.msg.dm && e.msg.ts > Date.now() - 2 * ECHO_WINDOW_MS);
// Eigene Kanalnachricht, deren Echo-Fenster (nach Senden oder Resend) noch offen ist
const echoOpen = () => [...state.msgs.values()].some((e) => e.msg.mine && !e.msg.dm && Math.max(...echoStarts(e.msg)) > Date.now() - ECHO_WINDOW_MS);

// Je Gerät entscheiden: App gerade offen -> kein Push; Chat stumm -> nie; Kanal auf "alle" -> jede Nachricht.
// standard = DM, Erwähnung oder Reaktion auf eine eigene Nachricht (das meldet MeshLink Chat ohne Einstellung).
const pushSkip = (conv, standard) => (sub) => {
  if ((state.visible.get(sub.endpoint) || 0) > Date.now()) return true;
  const pref = sub.prefs?.[`${state.source?.id}|${conv}`];
  if (pref === 'mute') return true;
  return !standard && pref !== 'all';
};

function maybePush(m) {
  if (!push.count() || m.mine || m.ownOther) return;
  if (m.ts < Date.now() - 10 * 60000) return; // nichts Altes nachträglich melden
  const fail = (e) => console.error('[push]', e.message);
  if (m.reaction) {
    // Wie im Messenger: Bescheid geben, wenn jemand auf MEINE Nachricht reagiert
    const target = state.msgs.get(str(m.replyId))?.msg;
    if (!target?.mine) return;
    const conv = target.dm ? `dm:${target.to}` : `ch:${target.channel}`;
    push.send((sub) => { const T = tFor(sub); return { title: T('notif.reacted', { name: senderName(m) }), body: T('notif.reactBody', { emoji: m.emoji, text: target.text.slice(0, 80) }), tag: `react:${target.id}`, conv, ts: m.ts }; }, pushSkip(conv, true)).catch(fail);
    return;
  }
  const mention = !m.dm && [...state.myNames].some((n) => m.text.includes(`@[${n}]`));
  const ch = state.channels.find((c) => c.index === m.channel);
  const conv = m.dm ? `dm:${m.from}` : `ch:${m.channel}`;
  push.send((sub) => {
    const T = tFor(sub);
    const chName = ch?.name || (m.channel === 0 ? T('channel.primary') : T('channel.n', { i: m.channel }));
    return {
      title: m.dm ? senderName(m) : T('notif.inConv', { name: senderName(m), conv: chName }),
      body: m.text.replace(/@\[([^\]]{1,40})\]/g, '@$1').slice(0, 200),
      tag: conv,
      conv,
      ts: m.ts,
    };
  }, pushSkip(conv, m.dm || mention)).catch(fail);
}

// Quelle wechseln: kompletter Neustart des Zustands für die neue Quelle (nichts wird gespeichert)
async function switchSource(id) {
  if (!state.sources.some((s) => s.id === id)) throw Object.assign(new Error('Unbekannte Quelle'), { status: 400 });
  for (let i = 0; polling && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  state.activeSourceId = id;
  Object.assign(state, {
    source: null, me: cfg.myNodeId, nodes: [], channels: [], lastMeta: 0, lastFull: 0, newest: 0, nodesSig: '',
    relays: [], pushReady: false,
  });
  state.myNames = new Set(cfg.myName ? [cfg.myName] : []);
  live.buf = []; live.seen.clear(); live.since = Date.now() - 5000; // Live-Pakete der alten Quelle nicht weiter zeigen
  for (const c of [state.msgs, state.chHeard, state.chHeardDirty, state.channelKeys, state.otherNames, state.pkIndex, state.reactions, state.scopes, state.delivery, state.resendMeta, state.dmHeard, state.dmRoute, state.dmSentRoute, state.dmEcho, state.resendAt, state.read]) c.clear();
  guessedNames.clear(); packetAccs.clear(); // Statistik-Forensik der alten Quelle vergessen
  await tick();
  broadcast('reset', { source: state.source });
  return state.source;
}

let pollTimer = null;
// Läuft schon ein Abgleich, warten Aufrufer auf genau diesen (statt sofort mit halbem Stand zurückzukehren)
let polling = null;
function tick() {
  if (!polling) polling = runTick().finally(() => { polling = null; });
  return polling;
}
async function runTick() {
  try {
    if (!state.source) await resolveSource();
    if (Date.now() - state.lastMeta > 60000) await refreshMeta();
    const full = !state.newest || Date.now() - state.lastFull > 300000;
    await pollMessages();
    if (full) { state.pushReady = true; catchUp = false; }
    setStatus(true, null);
  } catch (e) {
    console.error('[poll]', e.status || '', e.message);
    setStatus(false, e.message);
  }
}
function schedule(delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    await tick();
    schedule(clients.size ? cfg.pollMs : cfg.idlePollMs);
  }, delay);
}

module.exports = { resolveSource, msgCaps, refreshMeta, metaPayload, pollMessages, switchSource, tick, schedule };
