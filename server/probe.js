'use strict';
// Diagnose der echten MeshMonitor-API (ohne Geheimnisse).
const { cfg } = require('./config');
const { state } = require('./state');
const { asArray, mm, normMsg, sp, unwrap } = require('./upstream');
const { msgCaps, refreshMeta, resolveSource } = require('./poll');

// ---------------------------------------------------------------- Probe (Diagnose der echten API)

async function probe() {
  const out = { mmUrl: cfg.mmUrl, tokenSet: Boolean(cfg.mmToken) };
  const tryGet = async (label, p, raw = false) => {
    try {
      const j = await mm(p, { raw });
      const arr = asArray(j, 'sources', 'nodes', 'channels', 'messages', 'packets');
      out[label] = arr.length || Array.isArray(unwrap(j))
        ? { count: arr.length, keys: Object.keys(arr[0] || {}), sample: arr.slice(-2) }
        : j;
    } catch (e) {
      out[label] = { error: e.message, status: e.status };
    }
  };
  await tryGet('sources', '/sources');
  try { await resolveSource(); out.chosenSource = state.source; } catch (e) { out.chosenSource = { error: e.message }; }
  if (state.source) {
    await tryGet('status', `${sp()}/status`);
    await tryGet('channels', `${sp()}/channels`);
    await tryGet('nodes', `${sp()}/nodes`);
    await tryGet('messages', `${sp()}/messages?limit=20`);
    await tryGet('packets', `${sp()}/packets?limit=5`);
    if (state.source.protocol === 'meshcore') {
      await tryGet('meshcoreMessages', `/api/sources/${encodeURIComponent(state.source.id)}/meshcore/messages?limit=5`, true);
    }
    await refreshMeta().catch(() => {});
    out.normalizedSample = (Array.isArray(out.messages?.sample) ? out.messages.sample : []).map(normMsg);
  }
  out.detectedMe = state.me;
  out.mmVersion = state.mmVersion || null;
  out.caps = msgCaps();
  out.ownNames = [...state.myNames];
  return redactSecrets(out);
}
// Diagnose ohne Geheimnisse: Kanalschlüssel, Passwörter, Tokens usw. (Name des Felds, ohne Groß/klein) -> "***"
const SECRET_KEY = /^(psk|secret|key|privatekey|private_key|password|passwd|token|apikey|api_key|secretkey|secret_key)$/i;
function redactSecrets(v, depth = 0) {
  if (depth > 12 || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactSecrets(x, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = SECRET_KEY.test(k) && x != null && x !== '' && typeof x !== 'boolean' ? '***' : redactSecrets(x, depth + 1);
  return o;
}

module.exports = { probe };
