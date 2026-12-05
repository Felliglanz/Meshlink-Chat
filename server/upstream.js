'use strict';
// Verbindung zu MeshMonitor (REST-API) und Umwandeln der Antworten in das Format der App.
const crypto = require('node:crypto');
const { BROADCAST, cfg } = require('./config');
const { state } = require('./state');

// ---------------------------------------------------------------- Upstream (MeshMonitor)

async function mm(p, { method = 'GET', body, raw = false, timeout = 15000 } = {}) {
  const res = await fetch(cfg.mmUrl + (raw ? '' : '/api/v1') + p, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.mmToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 2000) }; }
  if (!res.ok) {
    const e = json?.error;
    const err = new Error((typeof e === 'object' ? e?.message || e?.code : e) || json?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = typeof e === 'object' ? e?.code : json?.code;
    err.body = json;
    throw err;
  }
  return json;
}

const unwrap = (j) => (j && typeof j === 'object' && !Array.isArray(j) && 'data' in j ? j.data : j);

function asArray(j, ...keys) {
  const d = unwrap(j);
  if (Array.isArray(d)) return d;
  for (const k of keys) {
    if (Array.isArray(d?.[k])) return d[k];
    if (Array.isArray(j?.[k])) return j[k];
  }
  return [];
}

function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v)) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

const str = (v) => (v == null ? '' : String(v));

// ---------------------------------------------------------------- Normalisierung
// Einzige Stelle, die das MeshMonitor-Datenformat kennt. Bei Abweichungen hier anpassen.

// Koordinaten: Grad, oder Meshtastic-Ganzzahl (×1e7); 0/ungültig = keine Position
function geo(v, max) {
  let x = Number(v);
  if (v == null || v === '' || !Number.isFinite(x) || x === 0) return null;
  if (Math.abs(x) > 1000) x /= 1e7;
  return Math.abs(x) <= max ? Math.round(x * 1e5) / 1e5 : null;
}

function normNode(n) {
  const id = str(n.nodeId ?? n.id ?? n.user?.id ?? (n.publicKey ? `mc:${n.publicKey}` : ''));
  return {
    id,
    num: n.nodeNum ?? n.num ?? null,
    long: str(n.longName ?? n.user?.longName ?? n.name ?? n.advName),
    short: str(n.shortName ?? n.user?.shortName),
    lastHeard: toMs(n.lastHeard ?? n.lastSeen ?? n.lastAdvert ?? n.updatedAt),
    firstHeard: toMs(n.firstHeard) || null, // MeshCore: erster Empfang auf dieser Quelle (ab MeshMonitor mit #5390)
    hops: n.hopsAway ?? null,
    snr: n.snr ?? null,
    local: Boolean(n.isLocal ?? n.isLocalNode ?? n.isMe ?? false),
    fav: Boolean(n.isFavorite ?? n.favorite ?? false),
    // MeshCore advType: 1 Companion, 2 Repeater, 3 Room-Server, 4 Sensor
    type: n.advType ?? null,
    lat: geo(n.latitude ?? n.lat ?? n.position?.latitude ?? n.latitudeI ?? n.position?.latitudeI, 90),
    lon: geo(n.longitude ?? n.lon ?? n.lng ?? n.position?.longitude ?? n.longitudeI ?? n.position?.longitudeI, 180),
  };
}

// MeshCore-Kanalart aus dem Schlüssel (psk, 16 Byte): Public = bekannter Schlüssel, Hashtag = erste 16 Byte von
// sha256("#name"), sonst privat. Der Schlüssel bleibt im Server (nur im Speicher, um einen Kanal ändern zu können);
// die App bekommt nur die Art – und den Schlüssel eines Kanals nur, wenn man ihn ausdrücklich zum Teilen anzeigt.
const PUBLIC_PSK = '8b3387e9c5cdea6ac9e5edbaa115cd72';
function keyHex(v0) {
  const v = str(v0).trim();
  if (/^[0-9a-f]{32}$/i.test(v)) return v.toLowerCase();
  if (v && /^[A-Za-z0-9+/=_-]{22,24}$/.test(v)) { try { const b = Buffer.from(v, 'base64'); if (b.length === 16) return b.toString('hex'); } catch { /* kein Schlüssel */ } }
  return null;
}
const tagKey = (name) => crypto.createHash('sha256').update(name.startsWith('#') ? name : `#${name}`).digest('hex').slice(0, 32);
function channelKind(c, name) {
  const hex = keyHex(c.psk ?? c.secret ?? c.key);
  if (!hex) return null; // unbekannt -> die App entscheidet am Namen
  if (hex === PUBLIC_PSK) return 'public';
  return name && tagKey(name) === hex ? 'hashtag' : 'private';
}
function normChannel(c, i) {
  const index = Number(c.index ?? c.channelIndex ?? c.slot ?? c.id ?? i);
  const role = c.role;
  if (role === 0 || role === 'DISABLED' || c.enabled === false) return null;
  const name = str(c.displayName ?? c.name);
  const mc = state.source?.protocol === 'meshcore' || str(c.protocol).toLowerCase() === 'meshcore';
  const kind = mc ? channelKind(c, name) : null;
  const hex = mc ? keyHex(c.psk ?? c.secret ?? c.key) : null;
  if (hex) state.channelKeys.set(index, hex); else state.channelKeys.delete(index);
  return { index, name, scope: c.scope || null, kind }; // ohne Namen: die App zeigt „Primär“/„Kanal n“ in ihrer Sprache
}

function deliveryState(m) {
  const s = m.deliveryState ?? m.delivery_state ?? m.status;
  if (typeof s === 'string' && s) return s.toLowerCase();
  if (m.delivered === true || m.deliveredAt) return 'delivered';
  if (m.delivered === false && /^sent-/.test(str(m.id))) return 'sent';
  if (m.ackFailed || m.routingErrorReceived) return 'failed';
  if (m.acknowledged || m.ackReceived || m.ack === true) return 'delivered';
  if (m.wantAck) return 'pending';
  return null;
}

function normMsg(m) {
  const id = str(m.id ?? m.messageId ?? m.uuid);
  let packetId = m.packetId ?? m.meshPacketId ?? m.requestId ?? null;
  if (packetId == null && /^\d+[-_]\d+$/.test(id)) packetId = Number(id.split(/[-_]/)[1]);
  const pk = m.fromPublicKey ?? m.senderPublicKey;
  // MeshCore-Kanalnachrichten tragen nur den Namen des Absenders
  const from = str(m.fromNodeId ?? m.from ?? m.senderId ?? (pk ? `mc:${pk}` : m.fromName ? `name:${m.fromName}` : ''));
  const toRaw = m.toNodeId ?? m.to ?? null;
  const channel = m.channel ?? m.channelIndex ?? null;
  const dm = Number(channel) === -1 || (toRaw != null && toRaw !== '' && !BROADCAST.has(str(toRaw).toLowerCase()));
  const text = str(m.text ?? m.message ?? m.content);
  const emojiField = m.emoji ?? m.isEmoji ?? m.reaction ?? null;
  const reaction = emojiField != null && emojiField !== 0 && emojiField !== '0' && emojiField !== false && emojiField !== '';
  const emojiChar = typeof emojiField === 'string' && !/^\d+$/.test(emojiField) ? emojiField : text;
  const hopStart = m.hopStart ?? null;
  const hopLimit = m.hopLimit ?? null;
  return {
    id,
    packetId: packetId == null ? null : String(packetId),
    from,
    name: m.fromName ?? m.senderName ?? null,
    to: toRaw == null ? null : str(toRaw),
    channel: channel == null ? null : Number(channel),
    dm,
    text,
    ts: toMs(m.createdAt ?? m.rxTime ?? m.timestamp ?? m.receivedAt) ?? Date.now(),
    replyId: m.replyId ?? m.reply_id ?? null,
    reaction,
    emoji: reaction ? emojiChar : null,
    state: deliveryState(m),
    hops: hopStart != null && hopLimit != null ? hopStart - hopLimit : m.hopCount ?? m.hops ?? m.pathLen ?? null,
    snr: m.rxSnr ?? m.snr ?? null,
    rssi: m.rxRssi ?? m.rssi ?? null,
    // MeshCore: Repeater-Hashes, über die die Nachricht kam ("a3,7f,02"); 0xff = feste Route
    path: parsePath(m.routePath),
    direct: m.pathLen === 255 || m.pathLen === 0xff,
  };
}

function parsePath(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
  if (!list) return null;
  const hops = list.map((x) => str(x).trim().toLowerCase()).filter((x) => /^[0-9a-f]{2,16}$/.test(x));
  return hops.length ? hops.slice(0, 64) : null;
}

function findMyNode(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return '';
  for (const k of ['localNodeId', 'myNodeId', 'ownNodeId']) if (obj[k]) return str(obj[k]);
  for (const k of ['localNode', 'localNodeInfo', 'myNode', 'myNodeInfo', 'self', 'node']) {
    const o = obj[k];
    if (o && typeof o === 'object') {
      if (o.nodeId) return str(o.nodeId);
      if (o.publicKey) return `mc:${o.publicKey}`;
    }
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const r = findMyNode(v, depth + 1);
      if (r) return r;
    }
  }
  return '';
}

const sp = () => `/sources/${encodeURIComponent(state.source.id)}`;
const mcPath = () => `/api/sources/${encodeURIComponent(state.source.id)}/meshcore`; // MeshCore-Teil (raw: true)

module.exports = { mm, unwrap, asArray, toMs, str, geo, normNode, PUBLIC_PSK, keyHex, tagKey, normChannel, normMsg, parsePath, findMyNode, sp, mcPath };
