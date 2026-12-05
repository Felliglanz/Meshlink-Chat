'use strict';
// API: Room-Server, Reaktionen, Resend.
const { state } = require('../state');
const { asArray, mm, str, toMs, unwrap, mcPath: mcp } = require('../upstream');
const { pkOf } = require('../nodes');
const { SEND_TIMEOUT_MS, mmError, readBody, send, pkFromBody } = require('../http');
const { schedule, tick } = require('../poll');
const { NEXT } = require('./next');

module.exports = async function roomsRoutes(req, res, url, p, T) {
  // ---- Room-Server
  if (p === '/api/rooms' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { rooms: [] });
    try {
      const list = asArray(await mm(`${mcp()}/rooms/servers`, { raw: true }), 'rooms');
      return send(res, 200, { rooms: list.map((r) => ({ id: `mc:${str(r.publicKey).toLowerCase()}`, name: r.advName || r.name || str(r.publicKey).slice(0, 8), lastSeen: toMs(r.lastSeen), snr: r.snr ?? null, loggedIn: Boolean(r.loggedIn) })) });
    } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/rooms/login' && req.method === 'POST') {
    const { b, pk } = await pkFromBody(req);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownRoom') });
    try {
      const r = b.saved
        ? await mm(`${mcp()}/rooms/login-with-saved`, { raw: true, method: 'POST', body: { publicKey: pk }, timeout: 90000 })
        : await mm(`${mcp()}/rooms/login`, { raw: true, method: 'POST', body: { publicKey: pk, password: str(b.password).slice(0, 64), rememberPassword: Boolean(b.remember) }, timeout: 90000 });
      const d = unwrap(r);
      if (r?.success === false || d?.success === false) return send(res, 422, { error: d?.error || r?.error || T('rooms.rejected'), code: 'ROOM_LOGIN_REJECTED' });
      return send(res, 200, { ok: true });
    } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/rooms/posts' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownRoom') });
    try {
      const list = asArray(await mm(`${mcp()}/messages/room/${pk}?limit=150`, { raw: true }), 'messages');
      const me = pkOf(state.me);
      const posts = list.filter((m) => !m.reactionEmoji).map((m) => ({
        id: str(m.id), text: str(m.text), ts: toMs(m.receivedAt ?? m.timestamp) || 0,
        name: m.authorName || m.fromName || m.senderName || null,
        mine: Boolean((me && str(m.fromPublicKey).toLowerCase() === me) || m.fromPublicKey === 'local' || /^sent-/.test(str(m.id))),
      })).sort((a, b) => a.ts - b.ts);
      return send(res, 200, { posts });
    } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/rooms/post' && req.method === 'POST') {
    const { b, pk } = await pkFromBody(req);
    const text = str(b.text).trim();
    if (!pk || !state.source || !text) return send(res, 400, { error: T('srv.badPost') });
    try {
      await mm(`${mcp()}/rooms/post`, { raw: true, method: 'POST', body: { roomPublicKey: pk, text }, timeout: 30000 });
      return send(res, 200, { ok: true });
    } catch (e) { return mmError(res, e, T); }
  }

  // Reaktion senden (MeshCore)
  if (p === '/api/react' && req.method === 'POST') {
    if (!state.source) return send(res, 503, { error: T('status.mmDown') });
    const b = await readBody(req);
    const id = str(b.id);
    const emoji = str(b.emoji);
    if (!id || id.length > 128 || !emoji || emoji.length > 64) return send(res, 400, { error: T('srv.badReaction') });
    try {
      await mm(`${mcp()}/messages/${encodeURIComponent(id)}/reaction`, { raw: true, method: 'POST', body: { emoji } });
      setTimeout(() => schedule(0), 800);
      setTimeout(() => schedule(0), 3000);
      return send(res, 200, { ok: true });
    } catch (e) { return mmError(res, e, T); }
  }

  // Echtes Resend: gleiche Bytes, gleicher Zeitstempel -> wer sie schon hat, verwirft die Kopie
  if (p === '/api/resend' && req.method === 'POST') {
    if (!state.source) return send(res, 503, { error: T('status.mmDown') });
    const b = await readBody(req);
    const id = str(b.id);
    if (!id || id.length > 128) return send(res, 400, { error: T('srv.badMessage') });
    try {
      const r = unwrap(await mm(`${mcp()}/messages/${encodeURIComponent(id)}/resend`, { raw: true, method: 'POST', body: {}, timeout: SEND_TIMEOUT_MS }));
      if (state.msgs.has(id)) state.resendAt.set(id, [...(state.resendAt.get(id) || []), Date.now()].slice(-5)); // neues Echo-Fenster
      setTimeout(() => schedule(0), 2500);
      return send(res, 200, { ok: true, resendCount: r?.resendCount ?? null });
    } catch (e) {
      // Wie beim Senden: keine Antwort in der Zeit heißt meist „läuft trotzdem“ – kein Fehler, nicht gleich nochmal
      if (e.name === 'TimeoutError' || e.name === 'AbortError' || e.status === 504) {
        console.log(`[resend] keine Antwort von MeshMonitor nach ${Math.round(SEND_TIMEOUT_MS / 1000)} s – vermutlich trotzdem wiederholt`);
        if (state.msgs.has(id)) state.resendAt.set(id, [...(state.resendAt.get(id) || []), Date.now()].slice(-5));
        setTimeout(() => schedule(0), 2500);
        return send(res, 202, { ok: true, pending: true, resendCount: null });
      }
      return mmError(res, e, T);
    }
  }

  return NEXT;
};
