'use strict';
// API: Push, Anwesenheit, Protokoll, Server-Einstellungen, Quelle, Diagnose.
const { BOOT_AT, LOG_MAX, logBuf, redactLog } = require('../log');
const { VERSION, applySettings, cfg, push, settings, tFor } = require('../config');
const { clients, state } = require('../state');
const { readBody, send } = require('../http');
const { refreshMeta, switchSource } = require('../poll');
const { checkPassword, clientIp, noteFailure, rateLimited, sessionCookie, settingsPayload } = require('../auth');
const { probe } = require('../probe');
const { NEXT } = require('./next');

module.exports = async function systemRoutes(req, res, url, p, T) {
  if (p === '/api/push/key' && req.method === 'GET') {
    return send(res, 200, { key: push.publicKey, persistent: push.persistent, subscriptions: push.count() });
  }
  if (p === '/api/push/subscribe' && req.method === 'POST') {
    const b = await readBody(req);
    try { push.add(b.subscription, b.prefs, b.watch, b.lang); } catch (e) { return send(res, 400, { error: T('srv.badSubscription') }); }
    return send(res, 200, { ok: true, persistent: push.persistent });
  }
  if (p === '/api/push/unsubscribe' && req.method === 'POST') {
    const b = await readBody(req);
    push.remove(String(b.endpoint || ''));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/push/test' && req.method === 'POST') {
    const r = await push.send((sub) => ({ title: 'MeshLink Chat', body: tFor(sub)('srv.pushTest'), tag: 'test', conv: null, ts: Date.now() }));
    return send(res, 200, { ok: r.some((x) => x.ok), results: r });
  }
  if (p === '/api/presence' && req.method === 'POST') {
    const b = await readBody(req);
    const ep = String(b.endpoint || '');
    if (ep) {
      if (b.visible) state.visible.set(ep, Date.now() + 45000); else state.visible.delete(ep);
      for (const [k, v] of state.visible) if (v < Date.now()) state.visible.delete(k);
    }
    return send(res, 200, { ok: true });
  }

  // ---- Protokoll zum Lesen (geschwärzt) mit kurzer Zustandsübersicht
  if (p === '/api/log' && req.method === 'GET') {
    return send(res, 200, {
      status: {
        version: VERSION, node: process.version, up: Date.now() - BOOT_AT, mmVersion: state.mmVersion || null, mmUrl: redactLog(cfg.mmUrl),
        source: state.source ? `${state.source.name} (${state.source.protocol})` : null, connected: Boolean(state.connected), error: state.error ? redactLog(state.error) : null,
        me: state.me || null, nodes: state.nodes.length, channels: state.channels.length, msgs: state.msgs.size, clients: clients.size,
        echoesChannel: state.chHeard.size, echoesDm: state.dmHeard.size, push: push.count(), settingsPersistent: settings.persistent, remoteAdmin: cfg.remoteAdmin,
      },
      lines: logBuf.slice(-LOG_MAX),
    });
  }

  // ---- Server-Einstellungen
  if (p === '/api/settings' && req.method === 'GET') return send(res, 200, settingsPayload());
  if (p === '/api/settings' && req.method === 'POST') {
    const b = await readBody(req);
    const before = { ...cfg };
    try { settings.update(b.values || {}); } catch (e) { return send(res, 400, { error: T('set.invalid', { field: e.field || '?' }), field: e.field }); }
    applySettings();
    push.setHosts(cfg.pushHosts);
    // Was sofort wirken soll
    if (cfg.myName && cfg.myName !== before.myName) state.myNames.add(cfg.myName);
    if (cfg.myNodeId !== before.myNodeId) { state.me = cfg.myNodeId || ''; state.lastMeta = 0; }
    if (cfg.remoteAdmin !== before.remoteAdmin || cfg.myNodeId !== before.myNodeId) { state.nodesSig = ''; await refreshMeta().catch(() => {}); }
    if (cfg.sourceId !== before.sourceId && state.sources.length) {
      const target = cfg.sourceId && state.sources.some((x) => x.id === cfg.sourceId) ? cfg.sourceId : state.sources.find((x) => x.primary)?.id;
      if (target && target !== state.source?.id) await switchSource(target).catch((e) => console.error('[settings] Quelle:', e.message));
    }
    return send(res, 200, settingsPayload());
  }
  if (p === '/api/settings/password' && req.method === 'POST') {
    const b = await readBody(req);
    const ip = clientIp(req);
    if (rateLimited(ip)) return send(res, 429, { error: T('srv.tooManyLogins') });
    if (!checkPassword(b.old || '')) { noteFailure(ip); await new Promise((r) => setTimeout(r, 600)); return send(res, 403, { error: T('set.pwWrong') }); }
    const pw = String(b.new || '');
    if (pw.length < 8 || pw.length > 200) return send(res, 400, { error: T('set.pwShort') });
    settings.setPassword(pw);
    // Alle anderen Geräte sind jetzt abgemeldet; dieses bekommt eine neue Sitzung
    return send(res, 200, { ok: true, persistent: settings.persistent }, { 'Set-Cookie': sessionCookie(req) });
  }
  if (p === '/api/settings/logout-all' && req.method === 'POST') {
    settings.logoutAll();
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req) });
  }

  if (p === '/api/source' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      return send(res, 200, { ok: true, source: await switchSource(String(b.id || '')) });
    } catch (e) {
      return send(res, e.status || 502, { error: e.status === 400 ? T('srv.unknownSource') : e.message });
    }
  }

  if (p === '/api/debug' && req.method === 'GET') {
    return send(res, 200, await probe());
  }

  return NEXT;
};
