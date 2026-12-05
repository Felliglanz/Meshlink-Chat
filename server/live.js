'use strict';
// Live-Pakete für die Karte (nur solange eine Karte sie abruft).
const { state } = require('./state');
const { asArray, mm, sp, str, toMs } = require('./upstream');
const { pkOf } = require('./nodes');
const { fillSenders, knownChannelHashes, packetText } = require('./netch');

// ---------------------------------------------------------------- Live-Pakete für die Karte
// MeshMonitor schickt "packet:flight" nur über Socket.io. Dieselben Angaben stehen im Paket-Log der v1-API:
// solange eine Karte "Live" anfragt (letzte 20 s), alle 3 s die neuen Pakete holen – EIN Abruf für alle Geräte.
// Nur im Speicher: höchstens 300 Einträge, nichts älter als 60 s. Absender, Weg, Typ, SNR; bei Kanal-Nachrichten Kanal,
// Absendername und Text (nur was MeshMonitor selbst entschlüsseln konnte; Absender über fillSenders), damit das Popup mehr als „unbekannt“ zeigt.
const LIVE_MS = 3000;
const live = { buf: [], seq: 0, wantAt: 0, since: 0, seen: new Set(), timer: null, busy: false, error: null };
function liveFlight(pk, known) {
  const t = toMs(pk.timestamp);
  if (!t) return null;
  const path = (Array.isArray(pk.path_hops) ? pk.path_hops : []).map((x) => str(x).toLowerCase()).filter((x) => /^[0-9a-f]{2,6}$/.test(x)).slice(0, 16);
  const sender = pkOf(pk.sender_public_key);
  const src = /^[0-9a-f]{2}$/i.test(str(pk.src_hash)) ? str(pk.src_hash).toLowerCase() : null;
  if (!sender && !src && !path.length) return null; // weder Absender noch Weg: nichts zu zeichnen
  const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const pt = packetText(pk, known);
  return {
    id: pk.id ?? null, chan: pt.chan, sender: pt.sender, text: pt.text ? pt.text.slice(0, 200) : null,
    t, kind: str(pk.payload_type_name || pk.payload_type).slice(0, 20), route: str(pk.route_type_name).slice(0, 20),
    from: sender ? `mc:${sender}` : null, src, path, snr: num(pk.snr), rssi: num(pk.rssi),
    hops: num(pk.hop_count), size: num(pk.payload_size), name: str(pk.advert_name).slice(0, 40) || null, // Name nur bei Adverts
  };
}
async function liveTick() {
  if (live.busy || !state.source || state.source.protocol !== 'meshcore') return;
  live.busy = true;
  try {
    const since = live.since || Date.now() - 5000;
    const arr = asArray(await mm(`${sp()}/packets?since=${since}&limit=200`), 'packets');
    const fresh = [];
    const known = knownChannelHashes();
    await fillSenders(arr.filter((pk) => !live.seen.has(pk.id != null ? String(pk.id) : `${pk.timestamp}|${pk.raw_hex || ''}`)));
    for (const pk of arr) {
      const key = pk.id != null ? String(pk.id) : `${pk.timestamp}|${pk.raw_hex || ''}`;
      if (live.seen.has(key)) continue;
      live.seen.add(key);
      const t = toMs(pk.timestamp);
      if (t && t > live.since) live.since = t;
      const f = liveFlight(pk, known);
      if (f) fresh.push(f);
    }
    fresh.sort((a, b) => a.t - b.t).forEach((f) => { f.seq = ++live.seq; live.buf.push(f); });
    const cut = Date.now() - 60000;
    while (live.buf.length && (live.buf.length > 300 || live.buf[0].t < cut)) live.buf.shift();
    if (live.seen.size > 5000) live.seen = new Set([...live.seen].slice(-2000));
    if (!live.since) live.since = since;
    live.error = null;
  } catch (e) { live.error = e.status === 403 ? 'FORBIDDEN' : e.message; }
  finally { live.busy = false; }
}
function liveWanted() {
  live.wantAt = Date.now();
  if (live.timer) return;
  live.since = Date.now() - 5000;
  live.timer = setInterval(() => {
    if (Date.now() - live.wantAt > 20000) { clearInterval(live.timer); live.timer = null; live.buf = []; live.seen.clear(); return; }
    liveTick();
  }, LIVE_MS);
  liveTick();
}

module.exports = { live, liveWanted };
