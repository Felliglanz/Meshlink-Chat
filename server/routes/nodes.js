'use strict';
// API: Telemetrie, Status, Traceroute (auch über eigenen Pfad).
const { state } = require('../state');
const { asArray, mm, parsePath, sp, str, unwrap, mcPath: mcp } = require('../upstream');
const { nodeById, nodeForHash, pkOf, traceView } = require('../nodes');
const { mmError, readBody, send } = require('../http');
const { companionContact, contactCache } = require('../dms');
const { nodeTelemetry } = require('../repeaters');
const { NEXT } = require('./next');

let customTraceBusy = false; // immer nur eine eigene Traceroute gleichzeitig (sie ändert kurz einen Kontakt-Pfad)

module.exports = async function nodesRoutes(req, res, url, p, T) {
  // Node-Details: Telemetrie-Verlauf (nur lesen, nichts wird gespeichert)
  if (p === '/api/node/telemetry' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days')) || 7));
    // b = Tagesanfänge (ms) in der Zeitzone des Geräts, für "Pakete pro Tag"
    const bounds = (url.searchParams.get('b') || '').split(',').map(Number).filter((x) => Number.isFinite(x) && x > 0).slice(0, 31).sort((a, b) => a - b);
    try { return send(res, 200, await nodeTelemetry(pk, days, bounds)); } catch (e) { return mmError(res, e, T); }
  }
  // Status (Repeater/Room) bzw. Sensorwerte (LPP) jetzt abfragen – sendet eine Anfrage ins Mesh
  if (p === '/api/node/status' && req.method === 'POST') {
    const b = await readBody(req);
    const pk = pkOf(b.id);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    const type = b.type === 'lpp' ? 'lpp' : 'status';
    try {
      const r = unwrap(await mm(`${sp()}/actions/request-telemetry`, { method: 'POST', body: { destination: `mc:${pk}`, type }, timeout: 90000 }));
      return send(res, 200, { ok: true, written: r?.written ?? null, series: (await nodeTelemetry(pk, 1).catch(() => ({}))).series || {} });
    } catch (e) { return mmError(res, e, T); }
  }
  // Traceroute starten (läuft im Hintergrund in MeshMonitor) und Ergebnisse lesen
  if (p === '/api/node/trace' && req.method === 'POST') {
    const b = await readBody(req);
    const pk = pkOf(b.id);
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    try {
      await mm(`${sp()}/actions/traceroute`, { method: 'POST', body: { destination: `mc:${pk}` } });
      return send(res, 200, { ok: true, at: Date.now() });
    } catch (e) { return mmError(res, e, T); }
  }
  // Traceroute über einen selbst gewählten Pfad (Repeater in Reihenfolge, der letzte ist das Ziel).
  // MeshMonitor tract nur den gespeicherten Pfad eines Kontakts – also: Pfad des Ziels kurz auf die Wahl setzen
  // (nur ein Befehl ans Gerät, nichts geht über Funk), Trace hin und zurück, danach den alten Pfad wiederherstellen.
  if (p === '/api/node/trace-custom' && req.method === 'POST') {
    if (!state.source || state.source.protocol !== 'meshcore') return send(res, 400, { error: T('srv.mcOnly') });
    const b = await readBody(req);
    const ids = Array.isArray(b.hops) ? b.hops.map(str).slice(0, 9) : [];
    const nodes = ids.map((x) => nodeById(x));
    if (!ids.length || ids.length > 8 || nodes.some((n) => !n || !pkOf(n.id) || (n.type !== 2 && n.type !== 3))) {
      return send(res, 400, { error: T('srv.traceHops', { n: 8 }) });
    }
    if (new Set(ids).size !== ids.length) return send(res, 400, { error: T('srv.traceDup') });
    if (customTraceBusy) return send(res, 409, { error: T('trace.busy'), code: 'TRACE_BUSY' });
    const pks = nodes.map((n) => pkOf(n.id));
    const target = pks[pks.length - 1];
    // Hash-Breite: 1 Byte, wenn jede gewählte Station damit eindeutig ist, sonst 2 (Trace kann nur 1 oder 2)
    const relays = state.nodes.filter((n) => (n.type === 2 || n.type === 3) && pkOf(n.id)).map((n) => pkOf(n.id));
    const unique = (w) => pks.every((k) => relays.filter((r) => r.startsWith(k.slice(0, w * 2))).length === 1);
    const width = unique(1) ? 1 : 2;
    const outHops = pks.slice(0, -1).map((k) => k.slice(0, width * 2));
    customTraceBusy = true;
    let original = null;
    let restored = false;
    const t0 = Date.now();
    const tag = `[trace-custom] ${nodes.map((n) => n.long || n.short || pkOf(n.id).slice(0, 8)).join(' › ')}`;
    console.log(`${tag}: Start (${width}-Byte-Kennungen, Pfad zum Ziel: ${outHops.join(',') || 'direkt'})`);
    try {
      original = await companionContact(target, true);
      if (!original) {
        console.log(`${tag}: Ziel ist kein Kontakt des Companions`);
        return send(res, 409, { error: T('srv.notContact'), code: 'NOT_A_CONTACT' });
      }
      await mm(`${mcp()}/contacts/${target}/out-path`, { raw: true, method: 'PUT', body: { outPath: outHops.join(','), hashBytes: width }, timeout: 20000 });
      console.log(`${tag}: Pfad gesetzt, sende Trace …`);
      let r;
      try {
        r = unwrap(await mm(`${mcp()}/contacts/${target}/trace-path`, { raw: true, method: 'POST', body: { autoReturn: true }, timeout: 75000 }));
      } catch (e) {
        if (e.status === 504 || e.name === 'TimeoutError') {
          console.log(`${tag}: keine Antwort nach ${Math.round((Date.now() - t0) / 1000)} s`);
          return send(res, 200, { ok: false, timeout: true, width, ms: Date.now() - t0 });
        }
        console.error(`${tag}: Trace fehlgeschlagen:`, e.status || '', e.code || '', e.message);
        throw e;
      }
      console.log(`${tag}: Antwort nach ${Math.round((Date.now() - t0) / 1000)} s, Weg ${(r?.path || []).join(',')}, SNR ${(r?.hops || []).map((h) => h?.snr).join('/')} / ${r?.lastSnr}`);
      const tokens = (Array.isArray(r?.path) ? r.path : []).map((t) => str(t).toLowerCase());
      const hops = (Array.isArray(r?.hops) ? r.hops : []).map((h) => (h?.snr == null ? null : Number(h.snr)));
      return send(res, 200, {
        ok: true, width,
        path: tokens.map((t) => { const n = nodeForHash(t); return { hash: t, id: n?.id || null, name: n ? n.long || n.short : null }; }),
        snrs: hops, lastSnr: r?.lastSnr ?? null, ms: Date.now() - t0,
      });
    } catch (e) {
      console.error(`${tag}: Fehler:`, e.status || '', e.code || '', e.message);
      return mmError(res, e, T);
    } finally {
      // Alten Pfad wiederherstellen (auch nach Fehlern). Flood bzw. unbekannt -> Pfad zurücksetzen.
      if (original) {
        try {
          const len = original.pathLen ?? original.path_len ?? original.outPathLen;
          const old = parsePath(original.outPath ?? original.out_path) || [];
          if (len == null || Number(len) < 0 || Number(len) === 255) await mm(`${mcp()}/contacts/${target}/reset-path`, { raw: true, method: 'POST', body: {}, timeout: 20000 });
          else await mm(`${mcp()}/contacts/${target}/out-path`, { raw: true, method: 'PUT', body: { outPath: old.join(','), hashBytes: old.length ? old[0].length / 2 : 1 }, timeout: 20000 });
          restored = true;
          console.log(`${tag}: alter Pfad des Ziels wiederhergestellt`);
        } catch (e) { console.error('[trace-custom] Pfad nicht wiederhergestellt:', e.status || '', e.message); }
        if (!restored) console.error(`[trace-custom] Bitte in MeshMonitor den Pfad von ${target.slice(0, 12)}… zurücksetzen`);
      }
      customTraceBusy = false;
      contactCache.at = 0;
    }
  }

  if (p === '/api/node/traces' && req.method === 'GET') {
    const pk = pkOf(url.searchParams.get('id'));
    if (!pk || !state.source) return send(res, 400, { error: T('srv.unknownNode') });
    try {
      // MeshMonitor filtert erst NACH dem Limit (die neuesten N Traces der ganzen Quelle) – deshalb
      // selbst filtern und großzügig abrufen, sonst fehlen Traces zu ruhigeren Nodes.
      const rows = asArray(await mm(`${sp()}/traceroutes?limit=200`), 'traceroutes');
      const traces = rows.map((t) => traceView(t, pk)).filter(Boolean).sort((a, c) => c.ts - a.ts).slice(0, 5);
      return send(res, 200, { traces });
    } catch (e) { return mmError(res, e, T); }
  }

  return NEXT;
};
