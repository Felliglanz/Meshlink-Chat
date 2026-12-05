'use strict';
// Anmeldung: Sitzungen, Passwort, Schutz gegen zu viele Versuche.
const crypto = require('node:crypto');
const path = require('node:path');
const { ENV_CFG, cfg, settings } = require('./config');
const { state } = require('./state');

// ---------------------------------------------------------------- Auth

// Schlüssel der Sitzungen: hängt am Passwort (aus der .env oder aus der App) und am Zähler „alle abmelden“.
// Ohne beides wie bisher – bestehende Sitzungen bleiben nach dem Update gültig.
const pwKey = () => { const salt = settings.sessionSalt(); return crypto.createHmac('sha256', cfg.secret).update(salt === '|0' ? cfg.password : `${cfg.password}|${salt}`).digest(); };
function sign(exp) {
  return crypto.createHmac('sha256', pwKey()).update(String(exp)).digest('base64url');
}
function makeSession() {
  const exp = Date.now() + cfg.sessionDays * 86400000;
  return `${exp}.${sign(exp)}`;
}
function validSession(req) {
  const m = /(?:^|;\s*)mc_session=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  let raw;
  try { raw = decodeURIComponent(m[1]); } catch { return false; }
  const [exp, sig] = raw.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const sessionCookie = (req) => `mc_session=${encodeURIComponent(makeSession())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${cfg.sessionDays * 86400}${isHttps(req) ? '; Secure' : ''}`;
// Für die Einstellungsseite: wirksame Werte, Werte aus der .env, was nur angezeigt wird (nie der Token selbst)
function settingsPayload() {
  const own = settings.values();
  const pick = (k) => ({ value: k === 'remoteAdminOff' ? Boolean(own.remoteAdminOff) : cfg[k], env: ENV_CFG[k], own: own[k] !== undefined });
  return {
    persistent: settings.persistent, ownPassword: settings.hasPassword(),
    fields: Object.fromEntries(['pollMs', 'idlePollMs', 'historyLimit', 'sessionDays', 'myName', 'myNodeId', 'sourceId', 'trustProxy', 'pushHosts', 'remoteAdminOff'].map((k) => [k, pick(k)])),
    fixed: { mmUrl: cfg.mmUrl, tokenSet: Boolean(cfg.mmToken), bind: cfg.host, port: cfg.port, remoteAdmin: ENV_CFG.remoteAdmin, envFile: path.join(__dirname, '..', '.env') },
    sources: state.sources.map((x) => ({ id: x.id, name: x.name, primary: x.primary })),
  };
}
function checkPassword(pw) {
  const own = settings.checkPassword(pw); // in der App geändert: nur noch dieses Passwort gilt
  if (own !== null) return own;
  const a = crypto.createHash('sha256').update(String(pw)).digest();
  const b = crypto.createHash('sha256').update(cfg.password).digest();
  return crypto.timingSafeEqual(a, b);
}
// Proxy-Header (Cloudflare, Reverse-Proxy) nur glauben, wenn TRUST_PROXY nicht 0 ist – ohne Proxy davor könnte sie jeder fälschen
const isHttps = (req) => cfg.trustProxy && (req.headers['x-forwarded-proto'] === 'https' || /https/.test(req.headers['cf-visitor'] || ''));
const clientIp = (req) => (cfg.trustProxy && req.headers['cf-connecting-ip']) || req.socket.remoteAddress || '?';

// Login-Bremse: 8 Fehlversuche je Adresse, zusätzlich 40 insgesamt (die Adresse im Header ließe sich fälschen)
const attempts = new Map(); // ip -> {count, until}
const GLOBAL_KEY = '*';
const limitFor = (k) => (k === GLOBAL_KEY ? 40 : 8);
function rateLimited(ip) {
  return [ip, GLOBAL_KEY].some((k) => {
    const a = attempts.get(k);
    return Boolean(a && a.until >= Date.now() && a.count >= limitFor(k));
  });
}
function noteFailure(ip) {
  for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k); // abgelaufene entfernen
  for (const k of [ip, GLOBAL_KEY]) {
    const a = attempts.get(k);
    if (!a) attempts.set(k, { count: 1, until: Date.now() + 15 * 60000 });
    else a.count++;
  }
}

module.exports = { validSession, sessionCookie, settingsPayload, checkPassword, clientIp, attempts, rateLimited, noteFailure };
