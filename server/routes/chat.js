'use strict';
// API: Start, Live-Verbindung, Senden, Karte, Gelesen-Stand.
const { broadcast, clients, state } = require('../state');
const { mm, sp, unwrap } = require('../upstream');
const { mapLinks, nameForHash, pkOf } = require('../nodes');
const { SEND_TIMEOUT_MS, SEC_HEADERS, readBody, send } = require('../http');
const { companionContact, contactRoute, prepareDmPath } = require('../dms');
const { metaPayload, refreshMeta, schedule, tick } = require('../poll');
const { NEXT } = require('./next');

module.exports = async function chatRoutes(req, res, url, p, T) {
  if (p === '/api/bootstrap' && req.method === 'GET') {
    if (!state.source || !state.lastMeta) await tick(); // gleich nach dem Start: ersten Abgleich abwarten
    const msgs = [...state.msgs.values()].map((e) => e.msg).sort((a, b) => a.ts - b.ts);
    return send(res, 200, { ...metaPayload(), messages: msgs, read: Object.fromEntries(state.read), connected: state.connected, error: state.error });
  }

  if (p === '/api/events' && req.method === 'GET') {
    // Obergrenze für gleichzeitig offene Live-Verbindungen (je offenem Tab eine) – der Browser versucht es später erneut
    if (clients.size >= 50) return send(res, 503, { error: T('srv.tooManyConns') });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SEC_HEADERS,
    });
    res.write(`retry: 3000\nevent: status\ndata: ${JSON.stringify({ connected: state.connected, error: state.error })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    if (clients.size === 1) schedule(0); // sofort auf schnelles Polling umschalten
    return;
  }

  if (p === '/api/send' && req.method === 'POST') {
    if (!state.source) await tick();
    if (!state.source) return send(res, 503, { error: state.error || T('status.mmDown') });
    const b = await readBody(req);
    const text = String(b.text || '').trim();
    if (!text) return send(res, 400, { error: T('srv.emptyMsg') });
    const body = { text };
    if (b.to) body.toNodeId = String(b.to);
    else {
      body.channel = Number(b.channel ?? 0);
      if (!Number.isInteger(body.channel) || body.channel < 0 || body.channel > 255) return send(res, 400, { error: T('srv.badChannel') });
    }
    if (b.replyId != null && b.replyId !== '') body.replyId = Number(b.replyId);
    if (b.emoji) body.emoji = 1;
    // Scope nur für diese Nachricht ('' = ausdrücklich ohne Scope); nur Kanal-Nachrichten
    if (!b.to && typeof b.scope === 'string' && b.scope.length <= 63) body.scope = b.scope.replace(/[^0-9A-Za-z-]/g, '');
    if (state.source.protocol === 'meshcore') { delete body.replyId; delete body.emoji; }
    let flood = null;
    let sentHops = null;
    if (b.to && state.source.protocol === 'meshcore') {
      flood = await prepareDmPath(pkOf(b.to));
      // Bleibt der Weg, geht die DM über ihn raus: merken, damit sich später der weitergebende Repeater benennen lässt
      if (!flood) {
        const c = await companionContact(pkOf(b.to), true).catch(() => null);
        const hops = c ? contactRoute(c).hops : [];
        if (hops.length) sentHops = hops.map((h) => ({ hash: h, name: nameForHash(h) }));
      }
    }
    try {
      // MeshMonitor antwortet erst, wenn der Companion die Nachricht angenommen hat – ist das Gerät beschäftigt
      // (Repeater-Anmeldung, Warteschlange), dauert das. Darum großzügig warten.
      const r = unwrap(await mm(`${sp()}/messages`, { method: 'POST', body, timeout: SEND_TIMEOUT_MS }));
      const newId = r?.messageId ?? r?.id;
      if (sentHops && newId != null) state.dmSentRoute.set(String(newId), sentHops);
      setTimeout(() => schedule(0), 300);
      setTimeout(() => schedule(0), 2500);
      return send(res, 200, { ok: true, id: r?.messageId ?? r?.id ?? null, result: r, flood });
    } catch (e) {
      // Keine Antwort in der Zeit heißt nicht „nicht gesendet“: oft ist sie längst draußen. Die App prüft dann,
      // ob sie in MeshMonitor auftaucht, statt einen Fehler zu melden (sonst sendet man sie doppelt).
      if (e.name === 'TimeoutError' || e.name === 'AbortError' || e.status === 504) {
        console.log(`[send] keine Antwort von MeshMonitor nach ${Math.round(SEND_TIMEOUT_MS / 1000)} s – vermutlich trotzdem gesendet, die App prüft nach`);
        for (const ms of [500, 3000, 8000, 20000]) setTimeout(() => schedule(0), ms);
        return send(res, 202, { ok: true, pending: true, id: null, flood });
      }
      console.error('[send]', e.status || '', e.message, JSON.stringify(e.body || {}).slice(0, 500));
      return send(res, e.status && e.status < 500 ? e.status : 502, { error: e.message, code: e.code });
    }
  }

  // Karte: Nodes mit Position (frisch, max. 60 s alt), Zeitpunkte der Nodes ohne Position und Verbindungen
  if (p === '/api/map' && req.method === 'GET') {
    if (!state.source) await tick();
    if (Date.now() - state.lastMeta > 60000) await refreshMeta().catch(() => {});
    const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days')) || 1));
    const withPos = [];
    const noPos = [];
    for (const n of state.nodes) {
      if (n.lat != null && n.lon != null) withPos.push({ id: n.id, long: n.long, short: n.short, type: n.type, fav: n.fav, local: n.local || n.id === state.me, lastHeard: n.lastHeard, hops: n.hops, snr: n.snr, lat: n.lat, lon: n.lon });
      else noPos.push(n.lastHeard || 0);
    }
    return send(res, 200, { nodes: withPos, noPos, me: state.me, links: await mapLinks(days) });
  }

  // Gelesen-Stand geräteübergreifend: der jeweils neuere Zeitpunkt gewinnt (nur im Speicher, max. 1000 Chats)
  if (p === '/api/read' && req.method === 'POST') {
    const b = await readBody(req);
    const changed = {};
    for (const [k, v] of Object.entries(b.read && typeof b.read === 'object' ? b.read : {}).slice(0, 200)) {
      const t = Number(v);
      if (k.length > 200 || !/^(ch|dm):/.test(k) || !Number.isFinite(t) || t <= 0) continue;
      const ts = Math.min(t, Date.now() + 5000);
      if (ts > (state.read.get(k) || 0) && (state.read.has(k) || state.read.size < 1000)) { state.read.set(k, ts); changed[k] = ts; }
    }
    if (Object.keys(changed).length) broadcast('read', changed);
    return send(res, 200, { ok: true });
  }

  return NEXT;
};
