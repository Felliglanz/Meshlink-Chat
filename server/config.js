'use strict';
// Einstellungen: .env plus Server-Einstellungen aus der App, Push, Sprache für Push-Texte.
const crypto = require('node:crypto');
const path = require('node:path');

const VERSION = '1.13.2';
const cfg = {
  // BIND_ADDR/HOST_PORT aus der .env; HOST/PORT haben Vorrang (ältere Installationen)
  port: Number(process.env.PORT || process.env.HOST_PORT || 8090),
  host: process.env.HOST || process.env.BIND_ADDR || '0.0.0.0',
  mmUrl: (process.env.MM_URL || 'http://localhost:8080').replace(/\/+$/, ''),
  mmToken: process.env.MM_TOKEN || '',
  sourceId: process.env.MM_SOURCE || '',
  password: process.env.APP_PASSWORD || '',
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  pollMs: Math.max(1000, Number(process.env.POLL_MS || 3000)),
  idlePollMs: Math.max(5000, Number(process.env.IDLE_POLL_MS || 15000)),
  historyLimit: Number(process.env.HISTORY_LIMIT || 500),
  myNodeId: process.env.MY_NODE_ID || '',
  myName: process.env.MY_NAME || '',
  sessionDays: Number(process.env.SESSION_DAYS || 30),
  // Repeater-Verwaltung (Admin-Login, Befehle) über MeshMonitor: nur wenn ausdrücklich eingeschaltet
  remoteAdmin: /^(1|true|yes|ja|on)$/i.test(process.env.REMOTE_ADMIN || ''),
  // Header eines vorgeschalteten Proxys (echte IP, HTTPS) übernehmen; Standard an, damit sich nichts ändert
  trustProxy: !/^(0|false|no|nein|off)$/i.test(process.env.TRUST_PROXY || ''),
};

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const { createPush } = require('./push');
const { createSettings } = require('./settings');
const fx = require('./forensics');
const i18n = require('./i18n');
// Einstellungen aus der App (☰ → Server-Einstellungen) gelten vor der .env, aber nur für freigegebene Werte
const settings = createSettings({ stateDir: process.env.STATE_DIRECTORY || null });
const ENV_CFG = { pollMs: cfg.pollMs, idlePollMs: cfg.idlePollMs, historyLimit: cfg.historyLimit, sessionDays: cfg.sessionDays, myName: cfg.myName,
  myNodeId: cfg.myNodeId, sourceId: cfg.sourceId, trustProxy: cfg.trustProxy, pushHosts: process.env.PUSH_HOSTS || '', remoteAdmin: cfg.remoteAdmin };
const floodContacts = () => settings.values().floodContacts || [];
function applySettings() {
  const v = settings.values();
  for (const k of ['pollMs', 'idlePollMs', 'historyLimit', 'sessionDays', 'myName', 'myNodeId', 'sourceId', 'trustProxy', 'pushHosts']) cfg[k] = v[k] !== undefined ? v[k] : ENV_CFG[k];
  cfg.remoteAdmin = ENV_CFG.remoteAdmin && !v.remoteAdminOff; // einschalten geht nur über die .env
}
applySettings();
const push = createPush({
  secret: cfg.secret,
  contact: process.env.PUSH_CONTACT || 'mailto:meshlink-chat@example.invalid',
  stateDir: process.env.STATE_DIRECTORY || null, // von systemd (StateDirectory=meshlink-chat)
  hosts: cfg.pushHosts,
});
const BROADCAST = new Set(['!ffffffff', 'ffffffff', '4294967295', '^all', 'broadcast', 'all']);

// Texte für ein Push-Abo in dessen Sprache (gemerkt beim Einschalten von Push)
const pushT = new Map();
const tFor = (sub) => { const code = i18n.match(sub?.lang) || i18n.DEFAULT; if (!pushT.has(code)) pushT.set(code, i18n.translator(code)); return pushT.get(code); };

module.exports = { VERSION, cfg, PUBLIC_DIR, fx, i18n, settings, ENV_CFG, floodContacts, applySettings, push, BROADCAST, tFor };
