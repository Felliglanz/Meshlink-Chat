'use strict';
// API: Repeater-Verwaltung (REMOTE_ADMIN=1).
const { cfg } = require('../config');
const { state } = require('../state');
const { mm, str, toMs, unwrap, mcPath: mcp } = require('../upstream');
const { pkOf } = require('../nodes');
const { mmError, send, pkFromBody } = require('../http');
const { ADMIN_DANGER, adminJobs, adminStatusValues, startAdminJob } = require('../repeaters');
const { NEXT } = require('./next');

module.exports = async function adminRoutes(req, res, url, p, T) {
  // ---- Repeater-Verwaltung (REMOTE_ADMIN=1): alles über MeshMonitor (…/meshcore/admin/*), MeshLink speichert nichts.
  // Das Passwort wird nur durchgereicht; merken kann es auf Wunsch MeshMonitor (verschlüsselt).
  // Anmelden, Status und Befehle dauern bis zu 2 Min. (Funk) -> Auftrag im Hintergrund, die App fragt nach.
  if (p.startsWith('/api/admin/')) {
    if (!cfg.remoteAdmin) return send(res, 403, { error: T('srv.adminOff'), code: 'ADMIN_DISABLED' });
    if (!state.source || state.source.protocol !== 'meshcore') return send(res, 400, { error: T('srv.adminMeshcore') });
    const adm = `${mcp()}/admin`;
    if (p === '/api/admin/job' && req.method === 'GET') {
      const j = adminJobs.get(str(url.searchParams.get('id')));
      if (!j) return send(res, 404, { error: T('srv.adminJobGone') });
      return send(res, 200, j.state === 'run' ? { state: 'run', since: j.at } : { state: j.state, result: j.result ?? null, error: j.error ?? null, code: j.code ?? null });
    }
    if (p === '/api/admin/session' && req.method === 'GET') {
      const pk = pkOf(url.searchParams.get('id'));
      if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
      try {
        const [sess, cap] = await Promise.all([ // beides nur Datenbank bei MeshMonitor, kein Funk
          mm(`${adm}/session/${pk}`, { raw: true }).then(unwrap),
          mm(`${adm}/credentials-capability`, { raw: true }).then(unwrap).catch(() => null),
        ]);
        return send(res, 200, { active: Boolean(sess?.active), reason: sess?.reason || null, loggedInAt: toMs(sess?.loggedInAt) || null, canRemember: Boolean(cap?.canRemember) });
      } catch (e) { return mmError(res, e, T); }
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      const { pk } = await pkFromBody(req);
      if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
      try { await mm(`${adm}/session/${pk}`, { raw: true, method: 'DELETE' }); return send(res, 200, { ok: true }); } catch (e) { return mmError(res, e, T); }
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      const { b, pk } = await pkFromBody(req);
      if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
      const saved = b.saved === true;
      const password = str(b.password).slice(0, 64);
      return startAdminJob(res, T, async () => {
        try {
          const r = saved
            ? await mm(`${adm}/login-with-saved`, { raw: true, method: 'POST', body: { publicKey: pk }, timeout: 130000 })
            : await mm(`${adm}/login`, { raw: true, method: 'POST', body: { publicKey: pk, password, rememberPassword: b.remember === true }, timeout: 130000 });
          return { ok: true, persisted: r?.persisted ?? unwrap(r)?.persisted ?? null };
        } catch (e) {
          // 401 heißt hier "Repeater hat abgelehnt bzw. nicht geantwortet", nicht "Token falsch"
          const reason = e.body?.reason || e.body?.code || e.code || null;
          if (e.status === 401 && e.body?.reason) throw Object.assign(new Error(reason === 'no_reply' ? T('srv.adminNoReply') : T('srv.adminRejected')), { code: reason === 'no_reply' ? 'NO_REPLY' : 'REJECTED' });
          if (e.status === 404 && reason === 'NO_STORED_CREDENTIAL') throw Object.assign(new Error(T('srv.adminNoSaved')), { code: reason });
          if (e.status === 410) throw Object.assign(new Error(T('srv.adminSavedOld')), { code: 'CREDENTIAL_KEY_ROTATED' });
          throw e;
        }
      });
    }
    if (p === '/api/admin/status' && req.method === 'POST') {
      const { pk } = await pkFromBody(req);
      if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
      return startAdminJob(res, T, async () => {
        const st = unwrap(await mm(`${adm}/status/${pk}`, { raw: true, timeout: 95000 })) || {};
        return { ts: Date.now(), values: adminStatusValues(st) };
      });
    }
    if (p === '/api/admin/cli' && req.method === 'POST') {
      const { b, pk } = await pkFromBody(req);
      const command = str(b.command).trim();
      if (!pk) return send(res, 400, { error: T('srv.unknownNode') });
      if (!command || Buffer.byteLength(command) > 230) return send(res, 400, { error: T('srv.adminBadCmd') });
      // Gefährliche Befehle nur mit Bestätigung (dieselbe Liste wie MeshMonitor, das sie zusätzlich selbst prüft)
      if (ADMIN_DANGER.test(command) && b.confirm !== true) return send(res, 400, { error: T('srv.adminConfirm'), code: 'DANGER_CONFIRM_REQUIRED' });
      return startAdminJob(res, T, async () => {
        const r = unwrap(await mm(`${adm}/cli`, { raw: true, method: 'POST', body: { publicKey: pk, command, confirm: b.confirm === true }, timeout: 85000 })) || {};
        return { reply: str(r.reply ?? r.response ?? '').slice(0, 4000), ms: r.elapsedMs ?? null };
      });
    }
    return send(res, 404, { error: 'not found' });
  }

  return NEXT;
};
