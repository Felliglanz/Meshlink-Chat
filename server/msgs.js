'use strict';
// Nachrichten aufbereiten: eigene erkennen, Weg, Reaktion, Scope; Reaktionen/Echos aus dem MeshCore-Teil.
const { state } = require('./state');
const { asArray, mm, normMsg, str, toMs } = require('./upstream');
const { applyDelivery, applyResendMeta, canonId, heardFor, heardList, routeOf } = require('./nodes');
const { applyDmEcho } = require('./dms');

// Rohe Nachricht von MeshMonitor -> Nachricht für die App (eigene erkannt, Weg, Reaktion, Scope).
// null = nicht anzeigbar (keine ID oder nicht entschlüsselter Kanal)
function buildMsg(raw) {
  const m = normMsg(raw);
  if (!m.id) return null;
  m.from = canonId(m.from);
  if (m.to) m.to = canonId(m.to);
  // Eigene Nachricht nur an der Kennung (sent-…) bzw. der eigenen Node-ID – NICHT am Namen: Kanal-Absender sind nur Text,
  // jeder könnte unter meinem Namen schreiben. Gleicher Name von einem anderen eigenen Gerät: „Eigene Nodes“ in der App.
  m.mine = Boolean((state.me && m.from === state.me) || /^sent-/.test(m.id));
  m.ownOther = !m.mine && Boolean(m.name && state.otherNames.has(m.name));
  if (m.dm) applyDmEcho(m); else m.heard = heardFor(m.id);
  m.route = routeOf(m);
  const rx = state.reactions.get(m.id);
  if (rx) { m.reaction = true; m.emoji = rx.emoji; m.replyId = rx.target; }
  m.scope = state.scopes.get(m.id) || null;
  applyDelivery(m);
  applyResendMeta(m);
  if (m.mine && m.dm) m.outRoute = state.dmRoute.get(m.id) || null;
  delete m.path; delete m.direct;
  if (!m.dm && m.channel != null && (m.channel < 0 || m.channel > 255)) return null;
  return m;
}

// Rückgabe: { ids, changed } – ids = alle IDs aus der Antwort (damit der Aufrufer sieht, ob eine wartende DM fehlte),
// changed = neu angelegte/geänderte Reaktionsnachrichten. MeshMonitors v1-Nachrichtenliste enthält Reaktionen NIE
// (im Quellcode herausgefiltert), nur dieser MeshCore-Teil liefert sie. Darum werden sie hier zu Nachrichten gemacht,
// sonst erscheint das Emoji nie unter der Zielnachricht. Angezeigt wird nur das Emoji – der rohe Text/die ID nie.
async function fetchReactions(full) {
  const list = asArray(await mm(`/api/sources/${encodeURIComponent(state.source.id)}/meshcore/messages?limit=${full ? 1000 : 200}`, { raw: true }), 'messages');
  const ids = new Set();
  const reactionRows = [];
  for (const r of list) {
    if (!r?.id) continue;
    ids.add(str(r.id));
    if (r.reactionEmoji && r.reactionTargetId) { state.reactions.set(str(r.id), { target: str(r.reactionTargetId), emoji: str(r.reactionEmoji) }); reactionRows.push(r); }
    // scopeCode: 0 = ohne Scope, >0 = mit Scope (Name nur, wenn MeshMonitor die Region kennt), null = unbekannt
    const code = r.scopeCode == null ? null : Number(r.scopeCode);
    const name = str(r.scopeName).trim() || null;
    state.scopes.set(str(r.id), { name, code: Number.isFinite(code) ? code : null });
    // Eigene Nachricht: welche Repeater sie hörbar weitergesendet haben (MeshMonitor ordnet selbst zu, heardBy).
    // DM oder Kanal? Bekannte Nachricht: wie MeshLink sie kennt. Sonst: MeshMonitor schreibt bei eigenen
    // Kanalnachrichten "channel-<Nummer>" als Empfänger (toPublicKey), bei DMs den echten Schlüssel (64 Hex).
    if (Array.isArray(r.heardBy) && r.heardBy.length) {
      const id = str(r.id);
      const known = state.msgs.get(id)?.msg;
      const to = str(r.toPublicKey).toLowerCase();
      const dm = known ? known.dm : r.isDm === true || r.channel === -1 || /^[0-9a-f]{64}$/.test(to);
      const list = heardList(r.heardBy);
      const store = dm ? state.dmHeard : state.chHeard;
      if (JSON.stringify(list) !== JSON.stringify(store.get(id) || [])) {
        store.set(id, list);
        (dm ? state.dmHeardDirty : state.chHeardDirty).add(id);
        echoLog.set(id, { dm, list, at: Date.now() });
      }
    }
    if (r.resendCount != null || r.lastResendAt != null) {
      const v = { n: Math.max(0, Math.floor(Number(r.resendCount) || 0)), last: toMs(r.lastResendAt) || null };
      const id = str(r.id); const old = state.resendMeta.get(id);
      if (!old || old.n !== v.n || old.last !== v.last) { state.resendMeta.set(id, v); state.resendDirty.add(id); }
    }
    const ds = str(r.deliveryStatus).toLowerCase();
    if (ds === 'delivered' || ds === 'failed' || ds === 'sent') {
      state.delivery.set(str(r.id), { state: ds, rtt: Number.isFinite(Number(r.roundTripMs)) && r.roundTripMs != null ? Math.round(Number(r.roundTripMs)) : null });
    }
  }
  flushEchoLog();
  // Reaktionen als Nachrichten anlegen (state.reactions ist oben schon gesetzt, buildMsg macht daraus reaction=true
  // mit Emoji und replyId=Ziel). Im Chat werden reaction-Nachrichten nicht als Blase, sondern nur als Emoji unter
  // der Zielnachricht gezeigt – die rohe Nachricht/ID sieht niemand.
  const changed = [];
  for (const r of reactionRows) {
    const m = buildMsg(r);
    if (!m || !m.reaction) continue;
    const sig = JSON.stringify(m);
    const prev = state.msgs.get(m.id);
    if (!prev || prev.sig !== sig) { state.msgs.set(m.id, { msg: m, sig }); changed.push(m); }
  }
  return { ids, changed };
}

// Protokoll: je Nachricht eine Zeile mit dem Endstand, sobald 20 s nichts mehr dazukam (statt einer Zeile je neuem
// Repeater). Beim Start nur eine Sammelzeile für schon bekannte Nachrichten.
const echoLog = new Map(); // id -> { dm, list, at }
let echoLogPrimed = false;
function flushEchoLog() {
  if (!echoLogPrimed) {
    echoLogPrimed = true;
    if (echoLog.size) console.log(`[echo] ${echoLog.size} ältere eigene Nachrichten mit gehörten Repeatern geladen`);
    echoLog.clear();
    return;
  }
  const now = Date.now();
  for (const [id, e] of echoLog) {
    if (now - e.at < 20000) continue;
    echoLog.delete(id);
    console.log(`[echo] ${e.dm ? 'DM' : 'Kanal'} ${id.slice(0, 24)}: ${e.list.length} Repeater (${e.list.map((h) => `${h.name || '#' + h.hash}${h.snr != null ? ` ${h.snr}` : ''}`).join(', ')})`);
  }
}

module.exports = { buildMsg, fetchReactions };
