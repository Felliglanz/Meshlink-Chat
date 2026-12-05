'use strict';
// API: Kontakt-Werkzeuge (Ping, Flood, Pfad), DM-Diagnose, Wege, Nachbarn, Favoriten.
const { floodContacts, settings } = require('../config');
const { broadcast, state } = require('../state');
const { asArray, mm, str, toMs, unwrap, mcPath: mcp } = require('../upstream');
const { nameForHash, nodeById, nodeForHash, pkOf } = require('../nodes');
const { mmError, readBody, send, pkFromBody } = require('../http');
const { companionContact, contactCache, contactRoute, pathResetAt } = require('../dms');
const { metaPayload } = require('../poll');
const { nodeLabel } = require('../ask');
const { NEXT } = require('./next');

module.exports = async function contactsRoutes(req, res, url, p, T) {
  // ---- Kontakt-Werkzeuge: Ping, Pfad zurücksetzen/suchen, gespeicherter Pfad, Nachbarn
  if (p === '/api/node/ping' && req.method === 'POST') {
    const { pk } = await pkFromBody(req);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    try { return send(res, 200, { ok: true, ...(unwrap(await mm(`${mcp()}/contacts/${pk}/ping`, { raw: true, method: 'POST', body: {}, timeout: 45000 })) || {}) }); } catch (e) { return mmError(res, e, T); }
  }
  // Flood-Liste: DMs an diesen Kontakt immer per Flood (gilt für alle Geräte, liegt in den Einstellungen)
  if (p === '/api/node/flood' && req.method === 'POST') {
    const b = await readBody(req);
    const pk = pkOf(b.id);
    if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
    const list = floodContacts().filter((x) => x !== pk);
    if (b.on === true) list.push(pk);
    const persistent = settings.update({ floodContacts: list.length ? list : null });
    broadcast('meta', metaPayload());
    return send(res, 200, { ok: true, floodContacts: floodContacts(), persistent });
  }
  if ((p === '/api/node/reset-path' || p === '/api/node/discover-path') && req.method === 'POST') {
    const { pk } = await pkFromBody(req);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    try {
      const r = unwrap(await mm(`${mcp()}/contacts/${pk}/${p.endsWith('reset-path') ? 'reset-path' : 'discover-path'}`, { raw: true, method: 'POST', body: {}, timeout: 30000 }));
      if (p.endsWith('reset-path')) pathResetAt.set(pk, Date.now());
      contactCache.at = 0;
      return send(res, 200, { ok: true, waitMs: Number(r?.suggestedTimeoutMs ?? r?.discoveryTimeoutMs) || null });
    } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/node/contact' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    try {
      const c = await companionContact(pk);
      if (!c) return send(res, 200, { known: false });
      const { hops, flood } = contactRoute(c);
      return send(res, 200, { known: true, flood, hops: hops.map((h) => ({ hash: h, name: nameForHash(h) })) });
    } catch (e) { return mmError(res, e, T); }
  }
  // Warum kam eine eigene DM nicht an? Fakten für die Diagnose in der App: aktueller Weg (aus dem Companion), wann jeder
  // Repeater darauf und der Empfänger zuletzt gehört wurden, gehörte Kopien, Zustellung. Bewerten tut die App.
  if (p === '/api/dm-diag' && req.method === 'GET') {
    const m = state.msgs.get(str(url.searchParams.get('id')))?.msg;
    if (!m || !m.mine || !m.dm || !state.source) return send(res, 404, { error: T('srv.unknownNode') });
    const pk = pkOf(m.to);
    const node = nodeById(m.to);
    const out = {
      state: m.state || null, rtt: m.rtt ?? null, ts: m.ts, resends: (state.resendAt.get(m.id) || []).length,
      recipient: { id: m.to, name: node ? nodeLabel(node) : str(m.to).slice(3, 11), lastHeard: node?.lastHeard || null, hops: node?.hops ?? null, known: Boolean(node) },
      heard: (m.heard || []).filter((r) => r.snr != null).map((r) => ({ hash: r.hash, name: r.name })), heardPath: (m.heard || []).filter((r) => r.snr == null).length,
      heardDirect: m.heardDirect || [], heardMode: m.heardMode || null, route: null,
    };
    if (pk && state.source.protocol === 'meshcore') {
      try {
        const c = await companionContact(pk, true);
        if (c) {
          const { hops, flood } = contactRoute(c);
          out.route = { flood, hops: hops.map((h) => { const n = nodeForHash(h); return { hash: h, name: n ? nodeLabel(n) : nameForHash(h), id: n?.id || null, lastHeard: n?.lastHeard || null }; }) };
        } else out.route = { unknownContact: true, hops: [], flood: true };
      } catch (e) { if (e.status !== 403) return mmError(res, e, T); out.routeForbidden = true; }
    }
    return send(res, 200, out);
  }
  // Wege aller Kontakte des Companions für die Kontaktliste: id -> Zahl der Hops (0 = direkt) oder 'flood'.
  // Kommt aus derselben gemerkten Kontaktliste wie /api/node/contact, kein eigener Abruf je Kontakt.
  if (p === '/api/contacts/routes' && req.method === 'GET') {
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { routes: {} });
    try {
      await companionContact('');
      const routes = {};
      for (const c of contactCache.list) {
        const pk = str(c.publicKey).toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(pk)) continue;
        const r = contactRoute(c);
        routes[`mc:${pk}`] = r.flood ? 'flood' : r.hops.length;
      }
      return send(res, 200, { routes });
    } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/node/neighbours' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    const live = url.searchParams.get('live') === '1';
    try {
      let list;
      let ts = null;
      let total = null;
      if (live) {
        // Eine Antwort des Repeaters fasst höchstens 10 Einträge (Firmware); weitere Seiten über offset, total = Tabellengröße
        const offset = Math.max(0, Math.min(1000, Number(url.searchParams.get('offset')) || 0));
        const r = unwrap(await mm(`${mcp()}/contacts/${pk}/neighbours?count=10&offset=${offset}&orderBy=2`, { raw: true, timeout: 60000 })) || {};
        ts = Date.now();
        total = Number.isFinite(Number(r.total)) ? Number(r.total) : null;
        list = (r.neighbours || []).map((n) => ({ key: str(n.fullPublicKey || '').toLowerCase() || null, prefix: str(n.publicKeyPrefix).toLowerCase(), name: n.name || null, snr: n.snr ?? null, secs: n.heardSecondsAgo ?? null }));
      } else {
        const items = asArray(unwrap(await mm(`${mcp()}/neighbors?node=${pk}`, { raw: true })), 'items');
        const rows = (Array.isArray(items) ? items : []).filter((i) => str(i.publicKey).toLowerCase() === pk);
        ts = Math.max(0, ...rows.map((r) => toMs(r.timestamp) || 0)) || null;
        list = rows.map((n) => ({ key: str(n.neighborPublicKey).toLowerCase(), prefix: str(n.neighborPublicKey).slice(0, 2).toLowerCase(), name: n.neighborName || null, snr: n.snr ?? null, secs: n.lastHeardSecs ?? null }));
      }
      const out = list.map((n) => {
        const node = (n.key && nodeById(`mc:${n.key}`)) || (!n.key && n.prefix ? nodeForHash(n.prefix) : null);
        return { id: node?.id || (n.key ? `mc:${n.key}` : null), hash: n.prefix, name: n.name || node?.long || node?.short || null, snr: n.snr, secs: n.secs };
      }).sort((a, b) => (b.snr ?? -99) - (a.snr ?? -99));
      return send(res, 200, { ts, total, neighbours: out.slice(0, 100) });
    } catch (e) { return mmError(res, e, T); }
  }

  // Favorit setzen/entfernen (MeshMonitor und Companion-Kontakt)
  if (p === '/api/node/favorite' && req.method === 'POST') {
    const { b, pk } = await pkFromBody(req);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    const fav = Boolean(b.fav);
    try {
      await mm(`${mcp()}/nodes/${pk}/favorite`, { raw: true, method: 'POST', body: { isFavorite: fav } });
      const n = nodeById(`mc:${pk}`);
      if (n) n.fav = fav;
      state.nodesSig = '';
      broadcast('meta', metaPayload());
      return send(res, 200, { ok: true, fav });
    } catch (e) { return mmError(res, e, T); }
  }

  return NEXT;
};
