'use strict';
// Alle /api-Anfragen: Anmeldung, Sitzung und CSRF prüfen, dann die Routen-Dateien der Reihe nach fragen.
const i18n = require('../i18n');
const { state } = require('../state');
const { readBody, send } = require('../http');
const { attempts, checkPassword, clientIp, noteFailure, rateLimited, sessionCookie, validSession } = require('../auth');
const { NEXT } = require('./next');
const chatRoutes = require('./chat');
const AFTER_MC_CHECK = [require('./channels'), require('./contacts'), require('./rooms'), require('./admin'), require('./nodes'),
  require('./packets'), require('./stats'), require('./system')];

async function handleApi(req, res, url) {
  const p = url.pathname;
  const T = i18n.translator(i18n.pick(req)); // Texte in der Sprache dieses Geräts

  if (p === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (rateLimited(ip)) return send(res, 429, { error: T('srv.tooManyLogins') });
    const body = await readBody(req);
    if (!checkPassword(body.password || '')) {
      noteFailure(ip);
      await new Promise((r) => setTimeout(r, 600));
      return send(res, 401, { error: T('srv.wrongPassword') });
    }
    attempts.delete(ip);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req) });
  }

  if (p === '/api/logout' && req.method === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'mc_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
  }

  if (!validSession(req)) return send(res, 401, { error: 'unauthorized' });

  // CSRF-Schutz für schreibende Requests: nur same-origin
  if (req.method !== 'GET') {
    const origin = req.headers.origin;
    let originHost = null;
    try { originHost = origin ? new URL(origin).host : null; } catch { originHost = ''; } // z. B. "null"
    if (origin && originHost !== req.headers.host) return send(res, 403, { error: 'bad origin' });
  }


  if ((await chatRoutes(req, res, url, p, T)) !== NEXT) return;

  // Diese Funktionen gibt es nur bei MeshCore (Kontakt-Schlüssel, MeshCore-Teil der API) – bei Meshtastic klar ablehnen
  const MC_ONLY = ['/api/advert', '/api/node/ping', '/api/node/flood', '/api/node/reset-path', '/api/node/discover-path', '/api/node/contact',
    '/api/node/neighbours', '/api/node/favorite', '/api/rooms/login', '/api/rooms/posts', '/api/rooms/post', '/api/react', '/api/resend'];
  if (MC_ONLY.includes(p) && state.source && state.source.protocol !== 'meshcore') return send(res, 400, { error: T('srv.mcOnly') });
  for (const routes of AFTER_MC_CHECK) if ((await routes(req, res, url, p, T)) !== NEXT) return;

  return send(res, 404, { error: 'not found' });
}

module.exports = { handleApi };
