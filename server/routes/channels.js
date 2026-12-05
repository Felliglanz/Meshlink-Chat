'use strict';
// API: Scopes, Kanäle/Scopes verwalten, Advert.
const crypto = require('node:crypto');
const { state } = require('../state');
const { PUBLIC_PSK, keyHex, mm, str, tagKey, mcPath: mcp } = require('../upstream');
const { mmError, readBody, send } = require('../http');
const { refreshMeta, tick } = require('../poll');
const { NEXT } = require('./next');

module.exports = async function channelsRoutes(req, res, url, p, T) {
  if (p === '/api/scopes' && req.method === 'GET') {
    if (!state.source) await tick();
    if (state.source?.protocol !== 'meshcore') return send(res, 200, { defaultScope: null, regions: [] });
    const [def, reg] = await Promise.allSettled([mm(`${mcp()}/config/default-scope`, { raw: true }), mm(`${mcp()}/saved-regions`, { raw: true })]);
    const rows = reg.status === 'fulfilled' && Array.isArray(reg.value?.regions) ? reg.value.regions.filter((r) => str(r?.name)) : [];
    const regions = rows.map((r) => str(r.name));
    return send(res, 200, {
      defaultScope: def.status === 'fulfilled' && typeof def.value?.scope === 'string' ? def.value.scope : null,
      regions: [...new Set(regions)].slice(0, 100),
      regionList: rows.slice(0, 100).map((r) => ({ id: Number(r.id), name: str(r.name) })).filter((r) => Number.isInteger(r.id)),
      readable: def.status === 'fulfilled',
    });
  }
  // ---- Kanäle und Scopes verwalten (MeshCore). Schreibt über MeshMonitor auf den Companion bzw. in MeshMonitor.
  if (p.startsWith('/api/manage/') && req.method === 'POST') {
    if (!state.source) return send(res, 503, { error: T('status.mmDown') });
    if (state.source.protocol !== 'meshcore') return send(res, 400, { error: T('srv.mcOnly') });
    const b = await readBody(req);
    const srcQ = encodeURIComponent(state.source.id);
    const after = async () => { state.lastMeta = 0; await refreshMeta().catch(() => {}); };
    const scopeOf = (v) => { if (v == null || v === '') return null; const x = str(v).trim().replace(/^#/, ''); return /^[a-z0-9-]{1,63}$/i.test(x) ? x : undefined; };
    try {
      if (p === '/api/manage/channel') {
        // Anlegen (ohne index) oder ändern. Hashtag: Schlüssel aus dem Namen. Privat: neuer, eingefügter oder bisheriger.
        const kind = b.kind === 'private' ? 'private' : 'hashtag';
        let name = str(b.name).trim();
        if (kind === 'hashtag') name = name.startsWith('#') ? name : `#${name}`;
        if (!name || name === '#' || Buffer.byteLength(name) > 31 || /[\u0000-\u001f]/.test(name)) return send(res, 400, { error: T('srv.chName') });
        const scope = b.scope === undefined ? undefined : scopeOf(b.scope);
        if (b.scope !== undefined && scope === undefined) return send(res, 400, { error: T('srv.scopeBad') });
        const exists = b.index != null;
        const index = exists ? Number(b.index) : (() => { const used = new Set(state.channels.map((c) => c.index)); for (let i = 1; i < 40; i++) if (!used.has(i)) return i; return -1; })();
        if (!Number.isInteger(index) || index < 1 || index > 63) return send(res, index === -1 ? 409 : 400, { error: T(index === -1 ? 'srv.chFull' : 'srv.chIndex') });
        if (exists && !state.channels.some((c) => c.index === index)) return send(res, 404, { error: T('srv.chIndex') });
        let hex;
        let fresh = false;
        if (kind === 'hashtag') hex = tagKey(name);
        else if (b.key) { hex = keyHex(b.key); if (!hex) return send(res, 400, { error: T('srv.chKey') }); }
        else if (!exists || b.newKey) { hex = crypto.randomBytes(16).toString('hex'); fresh = true; }
        else hex = state.channelKeys.get(index);
        if (!hex) return send(res, 409, { error: T('srv.chKeyUnknown') });
        if (hex === PUBLIC_PSK) return send(res, 400, { error: T('srv.chPublic') });
        const twin = [...state.channelKeys].find(([i, k]) => k === hex && i !== index);
        if (twin) return send(res, 409, { error: T('srv.chTwin', { name: state.channels.find((c) => c.index === twin[0])?.name || `#${twin[0]}` }) });
        await mm(`/api/channels/${index}`, { raw: true, method: 'PUT', timeout: 30000, body: { sourceId: state.source.id, name, psk: Buffer.from(hex, 'hex').toString('base64'), ...(scope !== undefined ? { scope } : {}) } });
        await after();
        return send(res, 200, { ok: true, index, key: fresh ? hex : undefined });
      }
      if (p === '/api/manage/channel-delete') {
        const index = Number(b.index);
        if (!Number.isInteger(index) || index < 1 || !state.channels.some((c) => c.index === index)) return send(res, 400, { error: T('srv.chIndex') });
        await mm(`/api/channels/${index}?sourceId=${srcQ}`, { raw: true, method: 'DELETE', timeout: 30000 });
        await after();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/manage/channel-key') {
        // Schlüssel zum Teilen anzeigen (nur auf ausdrücklichen Wunsch; Public ist bekannt, Hashtag folgt aus dem Namen)
        const index = Number(b.index);
        const hex = state.channelKeys.get(index);
        if (!hex) return send(res, 404, { error: T('srv.chKeyUnknown') });
        return send(res, 200, { key: hex, base64: Buffer.from(hex, 'hex').toString('base64') });
      }
      if (p === '/api/manage/default-scope') {
        const scope = scopeOf(b.scope);
        if (scope === undefined) return send(res, 400, { error: T('srv.scopeBad') });
        await mm(`${mcp()}/config/default-scope`, { raw: true, method: 'POST', body: { scope: scope || '' } });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/manage/region') {
        const name = scopeOf(b.name);
        if (!name) return send(res, 400, { error: T('srv.scopeBad') });
        await mm(`${mcp()}/saved-regions`, { raw: true, method: 'POST', body: { name } });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/manage/region-delete') {
        const id = Number(b.id);
        if (!Number.isInteger(id) || id < 0) return send(res, 400, { error: 'id' });
        await mm(`${mcp()}/saved-regions/${id}`, { raw: true, method: 'DELETE' });
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) { return mmError(res, e, T); }
  }

  if (p === '/api/advert' && req.method === 'POST') {
    if (!state.source) return send(res, 503, { error: T('status.mmDown') });
    const b = await readBody(req);
    const mode = b.mode === 'flood' ? 'flood' : 'zero_hop';
    try {
      await mm(`${mcp()}/advert`, { raw: true, method: 'POST', body: { mode } });
      return send(res, 200, { ok: true, mode });
    } catch (e) { return mmError(res, e, T); }
  }

  return NEXT;
};
