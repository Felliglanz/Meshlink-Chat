'use strict';
// HTTP-Helfer: Antworten, Body lesen, statische Dateien, Fehler von MeshMonitor übersetzen.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const i18n = require('./i18n');
const { PUBLIC_DIR } = require('./config');
const { pkOf } = require('./nodes');

const SEND_TIMEOUT_MS = Number(process.env.SEND_TIMEOUT_MS) || 60000; // nur für Tests änderbar
const mmErrT = i18n.translator(i18n.DEFAULT);
// Erwartbare Absagen von MeshMonitor (keine Störung): nur als Hinweis ins Protokoll, nicht als Fehler
const MM_EXPECTED = new Set(['RESEND_COOLDOWN', 'ALREADY_HEARD', 'ALREADY_DELIVERED', 'RESEND_LIMIT', 'RESEND_TOO_OLD']);
const MM_EXPECTED_TEXT = {
  RESEND_COOLDOWN: (e) => `Nochmal senden zu früh – MeshMonitor erlaubt es erst in ${e.body?.retryAfterSeconds ?? '?'} s wieder`,
  ALREADY_HEARD: () => 'Nochmal senden nicht nötig – ein Repeater hat die Nachricht schon weitergesendet',
  ALREADY_DELIVERED: () => 'Nochmal senden nicht nötig – die Nachricht ist schon zugestellt',
  RESEND_LIMIT: () => 'Nochmal senden: Höchstzahl an Wiederholungen erreicht',
  RESEND_TOO_OLD: () => 'Nochmal senden: Nachricht zu alt',
};
function mmError(res, e, T = mmErrT) {
  if (MM_EXPECTED.has(e.code)) console.log(`[resend] ${MM_EXPECTED_TEXT[e.code](e)}`);
  else console.error('[mm]', e.status || '', e.code || '', e.message);
  const status = e.status === 401 ? 502 : e.status && e.status < 500 ? e.status : 502; // 401 hieße für die App „abgemeldet“
  return send(res, status, { error: e.status === 401 ? T('srv.tokenRejected') : e.message, code: e.code || null, retryAfter: e.body?.retryAfter ?? e.body?.retryAfterSeconds ?? null });
}

// Verbindungen für die Karte: aus den Wegen empfangener Nachrichten (beobachtet) und
// den direkt gehörten Nachbarn des eigenen Nodes (MeshMonitor). Wird je Aufruf berechnet.
// ---------------------------------------------------------------- HTTP

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.fr https://server.arcgisonline.com https://*.tile.opentopomap.org; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC_HEADERS, ...headers });
  res.end(JSON.stringify(obj));
}

async function readBody(req, limit = 16384) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

// Body lesen und die Node-ID daraus als Schlüssel (Kontakt-Werkzeuge, Rooms, Repeater-Verwaltung)
const pkFromBody = async (req) => { const b = await readBody(req); return { b, pk: pkOf(b.id) }; };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
};

// Versionskennung aus dem Inhalt der App-Dateien. Ändert sich bei jedem Deploy mit Codeänderung.
// Die App besteht aus ES-Modulen unter public/js/ (ohne Build-Schritt).
const jsFiles = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => (e.isDirectory() ? jsFiles(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : [])); } catch { return []; } };
const APP_VERSION = (() => {
  const h = crypto.createHash('sha1');
  for (const f of [...jsFiles(path.join(PUBLIC_DIR, 'js')), 'style.css', 'sw.js', 'index.html', ...i18n.files()]) {
    try { h.update(fs.readFileSync(path.isAbsolute(f) ? f : path.join(PUBLIC_DIR, f))); } catch { /* fehlt */ }
  }
  return h.digest('hex').slice(0, 10);
})();

function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'bad path' }); }
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    try { serveFile(req, res, url, rel, file, err, data); } catch (e) {
      // Ein Fehler hier darf nie den ganzen Server beenden
      console.error('[static]', rel, e.message);
      if (!res.headersSent) send(res, 500, { error: 'internal error' }); else res.end();
    }
  });
}
function serveFile(req, res, url, rel, file, err, data) {
  if (err) return send(res, 404, { error: 'not found' });
  const ext = path.extname(file);
  if (rel === '/index.html') {
    // App-Dateien mit Version verlinken -> Browser lädt nach jedem Deploy garantiert neu.
    // Dazu die Sprache: Wörterbuch als JSON-Block (kein Skript, wird nicht ausgeführt), "<" maskiert.
    const lang = i18n.clientData(i18n.pick(req));
    data = Buffer.from(data.toString('utf8')
      .replace('<html lang="de">', `<html lang="${lang.lang}">`)
      .replace('<script type="application/json" id="i18n">{}</script>', () => `<script type="application/json" id="i18n">${JSON.stringify(lang).replace(/</g, '\\u003c')}</script>`)
      .replace('src="/js/main.js"', `src="/js/main.js?v=${APP_VERSION}"`)
      .replace('src="/js/theme.js"', `src="/js/theme.js?v=${APP_VERSION}"`)
      .replace('href="/style.css"', `href="/style.css?v=${APP_VERSION}"`));
  } else if (ext === '.js' && rel.startsWith('/js/')) {
    // Module untereinander mit derselben Version verlinken: nach einem Deploy lädt der Browser alle neu,
    // nie alte und neue gemischt (Module mit anderer URL wären sonst doppelt geladen)
    data = Buffer.from(data.toString('utf8').replace(/^(import\s+(?:[^'"\n]*?\sfrom\s+)?)'(\.{1,2}\/[^'?\n]+\.js)';$/gm, (all, pre, spec) => `${pre}'${spec}?v=${APP_VERSION}';`));
  } else if (rel === '/manifest.webmanifest') {
    // Beschreibung und Sprache der installierten App in der Sprache des Geräts
    const T = i18n.translator(i18n.pick(req));
    try { data = Buffer.from(JSON.stringify({ ...JSON.parse(data.toString('utf8')), description: T('app.description'), lang: T.lang }, null, 2)); } catch { /* Datei wie sie ist */ }
  }
  // Versionierte Dateien dürfen lange gecacht werden, alles andere wird jedes Mal geprüft
  const versioned = url.searchParams.get('v') === APP_VERSION;
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : ext === '.png' || ext === '.svg' || ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
    ...(rel === '/index.html' || rel === '/manifest.webmanifest' ? { Vary: 'Cookie, Accept-Language' } : {}),
    ...SEC_HEADERS,
  });
  res.end(data);
}

module.exports = { SEND_TIMEOUT_MS, SEC_HEADERS, mmErrT, mmError, send, readBody, pkFromBody, APP_VERSION, serveStatic };
