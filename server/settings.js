'use strict';
/*
 * MeshLink Chat – Einstellungen aus der App (☰ → Server-Einstellungen).
 *
 * Die .env bleibt die Grundlage (gehört root, der Dienst darf sie nicht ändern). Was in der App geändert wird, liegt
 * in $STATE_DIRECTORY/settings.json (Rechte 0600) und gilt vor der .env – aber nur für freigegebene, harmlose Werte.
 * Bewusst NICHT über die App: MeshMonitor-Adresse und Token (sonst ließe sich der Token an einen fremden Server
 * schicken), Bind-Adresse und Port (Aussperren) und das Einschalten der Repeater-Verwaltung.
 * Dazu: App-Passwort ändern (scrypt-Hash, nie im Klartext) und alle Geräte abmelden (Zähler in der Sitzungssignatur).
 * Ohne STATE_DIRECTORY gilt alles nur bis zum Neustart.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const HOST_RE = /^(\*\.)?[a-z0-9.-]+$/;
// Freigegebene Werte: Prüfung -> bereinigter Wert oder undefined (= ungültig). null = Wert aus der .env.
const FIELDS = {
  pollMs: (v) => int(v, 1000, 60000),
  idlePollMs: (v) => int(v, 5000, 300000),
  historyLimit: (v) => int(v, 50, 5000),
  sessionDays: (v) => int(v, 1, 365),
  myName: (v) => (typeof v === 'string' && v.trim().length <= 40 && !/[\u0000-\u001f]/.test(v) ? v.trim() : undefined),
  myNodeId: (v) => (typeof v === 'string' && (v === '' || /^(![0-9a-f]{8}|mc:[0-9a-f]{64})$/i.test(v.trim())) ? v.trim().toLowerCase() : undefined),
  sourceId: (v) => (typeof v === 'string' && v.length <= 80 && /^[\w.:-]*$/.test(v) ? v : undefined),
  trustProxy: (v) => (typeof v === 'boolean' ? v : undefined),
  pushHosts: (v) => {
    if (typeof v !== 'string' || v.length > 500) return undefined;
    const list = v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    return list.every((x) => HOST_RE.test(x) && x.length <= 120) ? list.join(',') : undefined;
  },
  remoteAdminOff: (v) => (typeof v === 'boolean' ? v : undefined), // Repeater-Verwaltung abschalten (einschalten nur in der .env)
  // Kontakte (öffentliche Schlüssel), an die DMs immer per Flood gehen (Weg vor jeder DM zurücksetzen)
  floodContacts: (v) => (Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && /^[0-9a-f]{64}$/i.test(x))
    ? [...new Set(v.map((x) => x.toLowerCase()))] : undefined),
};
function int(v, lo, hi) {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
}

function createSettings({ stateDir, log = console }) {
  const file = stateDir ? path.join(stateDir, 'settings.json') : null;
  let data = { values: {}, passwordHash: null, epoch: 0 };
  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(raw?.values || {})) { const c = FIELDS[k]?.(v); if (c !== undefined) data.values[k] = c; }
      if (typeof raw?.passwordHash === 'string' && /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(raw.passwordHash)) data.passwordHash = raw.passwordHash;
      if (Number.isInteger(raw?.epoch) && raw.epoch >= 0) data.epoch = raw.epoch;
    } catch (e) { if (e.code !== 'ENOENT') log.error('[settings] lesen fehlgeschlagen:', e.message); }
  }
  function persist() {
    if (!file) return false;
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, file);
      return true;
    } catch (e) { log.error('[settings] speichern fehlgeschlagen:', e.message); return false; }
  }
  // Mehrere Werte auf einmal: { key: Wert | null } (null = wieder wie in der .env). Wirft bei ungültigem Wert.
  function update(changes) {
    const next = { ...data.values };
    for (const [k, v] of Object.entries(changes || {})) {
      if (!FIELDS[k]) throw Object.assign(new Error(`unknown setting ${k}`), { status: 400, field: k });
      if (v === null) { delete next[k]; continue; }
      const c = FIELDS[k](v);
      if (c === undefined) throw Object.assign(new Error(`invalid value for ${k}`), { status: 400, field: k });
      next[k] = c;
    }
    data.values = next;
    return persist();
  }
  // Passwort: scrypt mit eigenem Salz; Vergleich in konstanter Zeit
  function setPassword(pw) {
    const salt = crypto.randomBytes(16);
    data.passwordHash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
    data.epoch++;
    return persist();
  }
  function checkHash(pw) {
    const [, salt, hash] = data.passwordHash.split('$');
    const a = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
    return crypto.timingSafeEqual(a, Buffer.from(hash, 'hex'));
  }
  function logoutAll() { data.epoch++; return persist(); }
  return {
    values: () => ({ ...data.values }),
    update,
    setPassword,
    hasPassword: () => Boolean(data.passwordHash),
    checkPassword: (pw) => (data.passwordHash ? checkHash(pw) : null), // null = kein eigenes Passwort, .env gilt
    // Geht in den Schlüssel der Sitzungssignatur ein: anderes Passwort oder "alle abmelden" = alle Sitzungen ungültig
    sessionSalt: () => `${data.passwordHash || ''}|${data.epoch}`,
    logoutAll,
    persistent: Boolean(file),
  };
}

module.exports = { createSettings, FIELDS };
