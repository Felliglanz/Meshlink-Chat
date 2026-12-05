'use strict';
// API: Repeater-Zustand, Erwähnungen, Frag die App, Statistik, Kanäle im Netz.
const fx = require('../forensics');
const { state } = require('../state');
const { str } = require('../upstream');
const { mmError, readBody, send } = require('../http');
const { mentionsSince } = require('../stats');
const { repeaterHealth } = require('../watch');
const { channelSamples, guessedNames, guessedVia, netChannels, tzOf } = require('../netch');
const { refreshMeta, tick } = require('../poll');
const { askBusy, askProfile, askRenames, rangeStats } = require('../ask');
const { NEXT } = require('./next');

module.exports = async function statsRoutes(req, res, url, p, T) {
  if (p === '/api/repeaters' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { repeaters: [] });
    if (Date.now() - state.lastMeta > 60000) await refreshMeta().catch(() => {});
    try { return send(res, 200, await repeaterHealth()); } catch (e) { return mmError(res, e, T); }
  }
  if (p === '/api/mentions' && req.method === 'GET') {
    if (!state.source) await tick();
    if (!state.source) return send(res, 503, { error: state.error || T('status.mmDown') });
    const days = Math.min(7, Math.max(1, Number(url.searchParams.get('days')) || 7));
    try { return send(res, 200, await mentionsSince(days)); } catch (e) { return mmError(res, e, T); }
  }

  if (p === '/api/ask' && req.method === 'GET') {
    if (!state.source) await tick();
    if (!state.source) return send(res, 503, { error: state.error || T('status.mmDown') });
    const what = url.searchParams.get('what');
    try {
      if (what === 'profile') return send(res, 200, await askProfile(str(url.searchParams.get('id')).slice(0, 80) || null, str(url.searchParams.get('name')).slice(0, 60) || null));
      if (state.source.protocol !== 'meshcore') return send(res, 200, { unsupported: true });
      if (what === 'renames') return send(res, 200, await askRenames());
      if (what === 'busy') return send(res, 200, await askBusy());
      return send(res, 400, { error: 'what?' });
    } catch (e) { return mmError(res, e, T); }
  }

  if (p === '/api/stats' && req.method === 'GET') {
    if (!state.source) await tick();
    if (!state.source) return send(res, 503, { error: state.error || T('status.mmDown') });
    try { return send(res, 200, await rangeStats(url.searchParams)); } catch (e) { return mmError(res, e, T); }
  }

  if (p === '/api/netchannels' && req.method === 'GET') {
    if (!state.source) await tick();
    if (!state.source) return send(res, 503, { error: state.error || T('status.mmDown') });
    if (state.source.protocol !== 'meshcore') return send(res, 400, { error: T('srv.mcOnly') });
    try { return send(res, 200, await netChannels(tzOf(url.searchParams))); } catch (e) { return mmError(res, e, T); }
  }

  // Namen eines fremden Hashtag-Kanals prüfen (Statistik → Kanal → Namen testen): nur gegen echte Pakete, nichts gespeichert
  if (p === '/api/stats/channel-guess' && req.method === 'POST') {
    const b = await readBody(req);
    const hash = str(b.hash).toLowerCase();
    if (!/^[0-9a-f]{2}$/.test(hash)) return send(res, 400, { error: 'hash?' });
    const names = (Array.isArray(b.names) ? b.names : [b.names]).map(str).flatMap((x) => x.split(/[\s,;]+/)).filter(Boolean).slice(0, 50);
    const samples = channelSamples(hash);
    if (!samples.length) return send(res, 200, { checked: 0, hits: [] });
    const hits = fx.verifyNames(samples, names);
    if (hits[0]) { guessedNames.set(hash, hits[0].name); guessedVia.set(hash, 'test'); }
    return send(res, 200, { checked: names.length, hits: hits.map((h) => ({ name: h.name, preview: h.sample.text.slice(0, 160), ts: h.sample.ts })) });
  }

  return NEXT;
};
