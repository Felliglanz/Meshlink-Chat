'use strict';
// API: Live-Pakete, Paket-Analyzer, Reach.
const { state } = require('../state');
const { asArray, mm, sp, str, toMs } = require('../upstream');
const { bump, nodeById, pkOf } = require('../nodes');
const { mmError, send } = require('../http');
const { live, liveWanted } = require('../live');
const { tick } = require('../poll');
const { fillSenders, knownChannelHashes, packetText } = require('../netch');
const { NEXT } = require('./next');

// Ein Paket für Paket-Analyzer und Paket-Fenster (auch aus der Live-Karte): verschlankt, Kanal/Absender/Text über packetText
const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
function packetOut(pk, known) {
  const { chan, sender } = packetText(pk, known);
  return {
    id: pk.id ?? null,
    t: toMs(pk.timestamp),
    type: num(pk.payload_type), kind: str(pk.payload_type_name).slice(0, 20) || null,
    route: num(pk.route_type), routeName: str(pk.route_type_name).slice(0, 20) || null,
    hops: num(pk.hop_count),
    path: (Array.isArray(pk.path_hops) ? pk.path_hops : []).map((x) => str(x).toLowerCase()).filter((x) => /^[0-9a-f]{2,6}$/.test(x)).slice(0, 64),
    snr: num(pk.snr), rssi: num(pk.rssi), size: num(pk.payload_size),
    raw: /^[0-9a-f]*$/i.test(str(pk.raw_hex)) ? str(pk.raw_hex).toLowerCase().slice(0, 1024) : null,
    src: /^[0-9a-f]{2,6}$/i.test(str(pk.src_hash)) ? str(pk.src_hash).toLowerCase() : null,
    from: pkOf(pk.sender_public_key) ? `mc:${pkOf(pk.sender_public_key)}` : null,
    name: str(pk.advert_name).slice(0, 40) || null,
    text: typeof pk.plaintext === 'string' ? pk.plaintext.slice(0, 400) : null,
    chan, sender,
  };
}

module.exports = async function packetsRoutes(req, res, url, p, T) {
  if (p === '/api/live' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { flights: [], seq: 0, unsupported: true });
    liveWanted();
    const after = Number(url.searchParams.get('after')) || 0;
    if (live.error === 'FORBIDDEN') return send(res, 403, { error: T('live.noPerm'), code: 'FORBIDDEN' });
    // after größer als der Zähler (Dienst neu gestartet) -> von vorn
    const list = after > live.seq ? live.buf : live.buf.filter((f) => f.seq > after);
    return send(res, 200, { seq: live.seq, flights: list.slice(-100), error: live.error || null });
  }
  // Ein einzelnes Paket (Paket-Fenster aus der Live-Karte): MeshMonitor kennt keinen Abruf nach ID, deshalb ab dem
  // Zeitpunkt des Pakets eine kleine Seite holen und darin die ID suchen. Nichts gespeichert.
  if (p === '/api/packet' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 404, { error: 'not found' });
    const id = str(url.searchParams.get('id'));
    const at = Number(url.searchParams.get('t')) || 0;
    if (!/^\d{1,15}$/.test(id) || !at) return send(res, 400, { error: 'bad id' });
    try {
      const j = await mm(`${sp()}/packets?since=${at - 1}&limit=100`);
      const pk = asArray(j, 'packets').find((x) => String(x.id) === id);
      if (!pk) return send(res, 404, { error: T('pk.gone') });
      await fillSenders([pk]);
      return send(res, 200, { packet: packetOut(pk) });
    } catch (e) {
      if (e.status === 403) return send(res, 403, { error: `${T('live.noPerm')} (packetmonitor:read)`, code: 'FORBIDDEN' });
      return mmError(res, e, T);
    }
  }
  // Paket-Analyzer: eine Seite aus MeshMonitors Paket-Log, gefiltert von MeshMonitor selbst. Wird nur durchgereicht
  // und verschlankt – MeshLink Chat speichert davon nichts. Höchstens 100 Pakete je Abruf, höchstens 2000 tief blättern.
  if (p === '/api/packets' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { packets: [], total: 0, unsupported: true });
    const q = url.searchParams;
    const limit = Math.min(100, Math.max(1, Number(q.get('limit')) || 50));
    const offset = Math.min(2000, Math.max(0, Number(q.get('offset')) || 0));
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    const int = (k, max) => { const v = q.get(k); return v != null && /^\d{1,3}$/.test(v) && Number(v) <= max ? v : null; };
    const hex = (k, re) => { const v = str(q.get(k)).toLowerCase(); return re.test(v) ? v : null; };
    const type = int('type', 15); if (type != null) qs.set('payload_type', type);
    const route = int('route', 3); if (route != null) qs.set('route_type', route);
    const via = hex('via', /^(?:[0-9a-f]{2}){1,3}$/); if (via) qs.set('path_hash', via);
    const src = hex('src', /^(?:[0-9a-f]{2}){1,3}$/); if (src) qs.set('src_hash', src);
    const from = hex('from', /^[0-9a-f]{2,64}$/); if (from) qs.set('sender', from);
    const search = str(q.get('q')).trim().slice(0, 64); if (search) qs.set('search', search);
    const after = Number(q.get('after')) || 0; if (after) qs.set('since', String(after + 1));
    try {
      const j = await mm(`${sp()}/packets?${qs}`);
      const known = knownChannelHashes();
      const list = asArray(j, 'packets');
      await fillSenders(list);
      const packets = list.map((pk) => packetOut(pk, known));
      return send(res, 200, { packets, total: num(j?.total) ?? null, offset, limit });
    } catch (e) {
      if (e.status === 403) return send(res, 403, { error: `${T('live.noPerm')} (packetmonitor:read)`, code: 'FORBIDDEN' });
      return mmError(res, e, T);
    }
  }
  // Reach (experimentell): Wen hört ein Repeater direkt, wer hört ihn? Aus den Wegen der Flood-Pakete im Paket-Log:
  // im Weg „… A › X › B …“ hat X A gehört und B hat X gehört; X vorne = X hörte den Absender, X hinten = du hörst X.
  // Nur Pakete, die bei dir angekommen sind. Je Kennungslänge (1–3 Byte) ein Abruf, max. 1000; nichts gespeichert.
  if (p === '/api/node/reach' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    if (state.source.protocol !== 'meshcore') return send(res, 200, { unsupported: true });
    try {
      const pages = await Promise.all([1, 2, 3].map((w) => mm(`${sp()}/packets?path_hash=${pk.slice(0, w * 2)}&limit=1000`).then((j) => ({ w, list: asArray(j, 'packets') }))));
      const seen = new Set();
      const hears = new Map(); const reaches = new Map();
      let used = 0; let oldest = null; let skipped = 0;
      const byHash = (h, anyType) => {
        const c = state.nodes.filter((n) => n.id.startsWith('mc:') && n.id.slice(3).toLowerCase().startsWith(h));
        if (anyType) return { n: c.length === 1 ? c[0] : null, cand: c.length };
        const pref = c.filter((n) => n.type === 2 || n.type === 3);
        return { n: pref.length === 1 ? pref[0] : c.length === 1 ? c[0] : null, cand: pref.length || c.length };
      };
      const bump = (map, key, base, t) => {
        const e = map.get(key) || { ...base, n: 0, last: 0 };
        e.n++; if (t > e.last) e.last = t;
        map.set(key, e);
      };
      const hopEntry = (h) => { const { n, cand } = byHash(h, false); return n ? { key: n.id, id: n.id, name: n.long || n.short || null, hash: h } : { key: `#${h}`, id: null, name: null, hash: h, amb: cand > 1 ? cand : 0 }; };
      for (const { w, list } of pages) {
        const h = pk.slice(0, w * 2);
        for (const pkt of list) {
          const key = pkt.id ?? `${pkt.timestamp}|${pkt.raw_hex}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const rt = Number(pkt.route_type ?? { TRANSPORT_FLOOD: 0, FLOOD: 1, DIRECT: 2, TRANSPORT_DIRECT: 3 }[pkt.route_type_name]);
          // Direkt geroutet: im Weg steht die geplante Route, nicht wer wen gehört hat. Trace: im Pfad stehen SNR-Werte.
          if (rt === 2 || rt === 3 || Number(pkt.payload_type) === 9) { skipped++; continue; }
          const path = (Array.isArray(pkt.path_hops) ? pkt.path_hops : []).map((x) => str(x).toLowerCase());
          const t = toMs(pkt.timestamp) || 0;
          let hit = false;
          path.forEach((x, i) => {
            if (x !== h) return;
            hit = true;
            if (i === 0) {
              const sender = pkOf(pkt.sender_public_key);
              const sn = sender ? nodeById(`mc:${sender}`) : null;
              if (sender) bump(hears, `mc:${sender}`, { id: `mc:${sender}`, name: sn?.long || sn?.short || str(pkt.advert_name) || null, hash: sender.slice(0, 4), origin: true }, t);
              else if (/^[0-9a-f]{2,6}$/i.test(str(pkt.src_hash))) {
                const sh = str(pkt.src_hash).toLowerCase();
                const { n, cand } = byHash(sh, true);
                bump(hears, n ? n.id : `src#${sh}`, n ? { id: n.id, name: n.long || n.short || null, hash: sh, origin: true } : { id: null, name: null, hash: sh, origin: true, amb: cand > 1 ? cand : 0 }, t);
              }
            } else { const e = hopEntry(path[i - 1]); bump(hears, e.key, e, t); }
            if (i === path.length - 1) bump(reaches, 'me', { id: state.me || null, me: true, name: null, hash: null }, t);
            else { const e = hopEntry(path[i + 1]); bump(reaches, e.key, e, t); }
          });
          if (hit) { used++; if (!oldest || t < oldest) oldest = t; }
        }
      }
      const out = (m) => [...m.values()].filter((e) => e.id !== `mc:${pk}`).sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 60)
        .map(({ key, ...e }) => e);
      return send(res, 200, { hears: out(hears), reaches: out(reaches), packets: used, skipped, since: oldest });
    } catch (e) {
      if (e.status === 403) return send(res, 403, { error: `${T('live.noPerm')} (packetmonitor:read)`, code: 'FORBIDDEN' });
      return mmError(res, e, T);
    }
  }

  return NEXT;
};
