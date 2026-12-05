'use strict';
// Gemeinsamer Zustand im Speicher und Live-Verbindungen zur App (Server-Sent Events).
const { cfg } = require('./config');

// ---------------------------------------------------------------- Zustand & Polling

const state = {
  source: null, // {id, name, protocol}
  me: cfg.myNodeId,
  myNames: new Set(cfg.myName ? [cfg.myName] : []),
  otherSources: [], // weitere Quellen in MeshMonitor (nur zum Erkennen eigener Nodes)
  otherNames: new Set(),
  nodes: [],
  channels: [],
  msgs: new Map(), // id -> {msg, sig}
  connected: false,
  error: null,
  lastMeta: 0,
  lastFull: 0,
  newest: 0, // höchster createdAt (ms) der Quelle
  nodesSig: '',
  sources: [],
  activeSourceId: '', // zur Laufzeit gewählte Quelle (nur im Speicher; nach Neustart gilt MM_SOURCE bzw. primär)
  relays: [], // {pk, name, adv} für Repeater-Namen
  pkIndex: new Map(), // erste 12 Hex-Zeichen des Public Keys -> [volle Node-IDs]
  channelKeys: new Map(), // MeshCore: Kanalindex -> Schlüssel (Hex), nur im Speicher, nie an die App (außer "Schlüssel zeigen")
  chHeard: new Map(), // msgId -> [{hash, name, snr, hops}] – eigene Kanalnachrichten, von MeshMonitor (heardBy)
  chHeardDirty: new Set(),
  dmHeard: new Map(), // msgId -> [{hash, name, snr, hops}] – eigene DMs, von MeshMonitor (heardBy, ab 4.17.3)
  dmEcho: new Map(), // msgId -> {mode, heard, direct} – gehörte Kopien einer eigenen DM, nach Flood/festem Weg getrennt (Paket-Log)
  dmRoute: new Map(), // msgId -> {hops, flood} – Weg einer zugestellten eigenen DM (Kontakt-Pfad nach dem ACK); null = schon versucht
  dmSentRoute: new Map(), // msgId -> [{hash, name}] – gespeicherter Weg des Kontakts beim Senden (darüber ging die DM raus)
  dmHeardDirty: new Set(),
  resendMeta: new Map(), // eigene Nachricht -> { n, last }: Wiederholungen laut MeshMonitor (auch automatische)
  resendDirty: new Set(),
  resendAt: new Map(), // msgId -> [Zeitpunkte der Resends] (öffnet jeweils ein neues Echo-Fenster)
  reactions: new Map(), // MeshCore: msgId -> {target, emoji} (aus /api/sources/…/meshcore/messages)
  scopes: new Map(), // MeshCore: msgId -> {name, code} – Scope/Region, mit der die Nachricht gesendet wurde
  delivery: new Map(), // MeshCore: msgId -> {state, rtt} – Zustellung eigener DMs (ACK vom Empfänger)
  pushReady: false, // erst nach dem ersten vollständigen Abruf pushen (kein Verlauf als "neu")
  visible: new Map(), // Push-Endpoint -> sichtbar bis (dieses Gerät hat die App gerade offen)
  read: new Map(), // Chat -> gelesen bis (ms); gleicht Handy und PC ab, nur im Speicher
};
const clients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

function setStatus(connected, error) {
  const changed = connected !== state.connected || (error || null) !== state.error;
  state.connected = connected;
  state.error = error || null;
  if (changed) broadcast('status', { connected, error: state.error });
}

module.exports = { state, clients, broadcast, setStatus };
