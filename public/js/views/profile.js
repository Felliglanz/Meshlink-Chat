/* MeshLink Chat – Node-Steckbrief (letzte 24 h aus dem Paket-Log von MeshMonitor).
   Ein Baustein für alle Absprünge: Overlay auf der Karte (kompakt), Node-Seite (ganz) und „Frag die App“.
   Gerechnet wird im Server (Frag-die-App-Steckbrief, /api/ask?what=profile), hier nur angezeigt. */

import { LOC, T } from '../core/i18n.js';
import { ago, esc, hm, nf } from '../core/util.js';
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { liveKind } from '../map/live.js';
import { openPacket } from '../map/packets.js';
import { toast } from '../ui.js';

// Kurz gemerkt (nur im Speicher, höchstens 20 Nodes, 60 s): Overlay und Node-Seite fragen nicht doppelt
const cache = new Map();
export async function loadProfile(id) {
  const c = cache.get(id);
  if (c && Date.now() - c.at < 60000) return c.data;
  const data = await api(`/api/ask?what=profile&id=${encodeURIComponent(id)}`);
  cache.set(id, { at: Date.now(), data });
  while (cache.size > 20) cache.delete(cache.keys().next().value);
  return data;
}

const hop = (h) => esc(h.name || `#${h.hash}`);
const kindLabel = (k) => liveKind(k)[1];
const row = (k, v, note = '') => (v == null || v === '' ? '' : `<div class="info-row prof-row"><span>${esc(k)}</span><b>${v}${note ? `<small>${note}</small>` : ''}</b></div>`);
const pct = (a, b) => (a && b ? ` (${nf((a / b) * 100, a / b < 0.1 ? 1 : 0)} %)` : '');
const snr = (v) => (v == null ? '' : ` · Ø SNR ${nf(v, 1)} dB`);

// Steckbrief-Zeilen. full = alles (Node-Seite); sonst die kompakte Auswahl fürs Karten-Overlay.
export function profileHtml(p, full = false) {
  const tr = p?.traffic;
  if (p?.packetForbidden) return `<div class="muted">${esc(T('ask.pkForbidden'))}</div>`;
  if (!tr) return `<div class="muted">${esc(T('prof.none'))}</div>`;
  const out = [];
  out.push(row(T('prof.sent'), nf(tr.sent.n), tr.sent.last ? esc(T('prof.lastAgo', { ago: ago(tr.sent.last) })) : ''));
  const adv = tr.sent.kinds.find((k) => k.kind === 'ADVERT')?.n || 0;
  if (adv || full) out.push(row(T('prof.adverts'), nf(adv), tr.adverts[0] ? esc(T('prof.lastAgo', { ago: ago(tr.adverts[0].t) })) : ''));
  out.push(row(T('prof.relayed'), `${nf(tr.relay.n)}${pct(tr.relay.n, tr.total)}`,
    [tr.relay.last ? T('prof.lastAgo', { ago: ago(tr.relay.last) }) : '', tr.relay.unsure ? T('prof.unsure', { n: nf(tr.relay.unsure) }) : ''].filter(Boolean).map(esc).join(' · ')));
  if (tr.heard.direct.n) out.push(row(T('prof.direct'), `${nf(tr.heard.direct.n)}×${snr(tr.heard.direct.snr)}`));
  if (tr.heard.lastHop.n) out.push(row(T('prof.lastHop'), `${nf(tr.heard.lastHop.n)}×${snr(tr.heard.lastHop.snr)}`));
  if (tr.medianHops != null) out.push(row(T('prof.hops'), nf(tr.medianHops)));
  const nb = [...tr.prev, ...tr.next].reduce((m, h) => { const k = h.name || h.hash; m.set(k, { ...h, n: (m.get(k)?.n || 0) + h.n }); return m; }, new Map());
  const nbs = [...nb.values()].sort((a, b) => b.n - a.n).slice(0, full ? 8 : 3);
  if (nbs.length) out.push(row(T('prof.neighbours'), nbs.map((h) => `${hop(h)} <small class="prof-n">${nf(h.n)}</small>`).join(', ')));
  if (full) {
    // gleiche Anzeige-Namen zusammenfassen (REQ, RESPONSE, ANON_REQ = „Abfrage“)
    const kinds = tr.sent.kinds.reduce((m, k) => m.set(kindLabel(k.kind), (m.get(kindLabel(k.kind)) || 0) + k.n), new Map());
    if (kinds.size) out.push(row(T('prof.kinds'), [...kinds].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${esc(l)} ${nf(n)}`).join(' · ')));
    if (tr.hashBytes) out.push(row(T('prof.hashBytes'), esc(T('prof.bytes', { n: tr.hashBytes }))));
    if (tr.clock) {
      const s = tr.clock.s; const a = Math.abs(s);
      out.push(row(T('prof.clock'), esc(a <= 30 ? T('prof.clockOk') : T(s > 0 ? 'prof.clockAhead' : 'prof.clockBehind', { t: a < 5400 ? T('prof.min', { n: nf(a / 60, a < 600 ? 1 : 0) }) : T('prof.hours', { n: nf(a / 3600, 1) }) }))));
    }
  }
  const ways = tr.ways.slice(0, full ? 5 : 2);
  const html = [`<div class="prof-rows">${out.join('')}</div>`];
  if (ways.length) {
    html.push(`<div class="prof-sec">${esc(T('prof.ways'))}</div>`);
    html.push(ways.map((w) => `<div class="prof-way"><span>${w.path.map(hop).join(' › ')} › ${esc(T('common.you'))}</span><small>${nf(w.n)}×</small></div>`).join(''));
  }
  if (full && tr.adverts.length) {
    html.push(`<div class="prof-sec">${esc(T('prof.lastAdverts'))}</div>`);
    html.push(tr.adverts.map((a) => pkRow(a, 'ADVERT', [a.flood ? 'Flood' : T('prof.directRoute'), a.via ? T('prof.via', { name: a.via.name || `#${a.via.hash}` }) : T('prof.heardDirect'), a.snr != null ? `SNR ${nf(a.snr, 1)}` : ''].filter(Boolean).join(' · '))).join(''));
  }
  if (tr.recent.length) {
    html.push(`<div class="prof-sec">${esc(T('prof.recent'))}</div>`);
    html.push(tr.recent.slice(0, full ? 8 : 4).map((r) => pkRow(r, r.kind, T(r.role === 'from' ? 'prof.roleFrom' : 'prof.roleVia'))).join(''));
  }
  const notes = [T('prof.note')];
  if (tr.share1 > 1) notes.push(T('prof.ambiguous', { n: tr.share1 }));
  if (tr.truncated) notes.push(T('prof.truncated'));
  html.push(`<div class="hint">${esc(notes.join(' '))}</div>`);
  return html.join('');
}
// Paket-Zeile zum Antippen: öffnet das Paket-Fenster (dasselbe wie im Analyzer und auf der Live-Karte)
function pkRow(r, kind, sub) {
  const [color] = liveKind(kind);
  const open = r.id != null ? ` data-prof-pk="${esc(r.id)}" data-prof-t="${esc(r.t)}"` : '';
  return `<button class="prof-pk"${open} ${open ? '' : 'disabled'}><i style="background:${color}"></i><span>${esc(kindLabel(kind))}<small>${esc(sub)}</small></span><time>${esc(new Date(r.t).toDateString() === new Date().toDateString() ? hm(r.t) : new Date(r.t).toLocaleString(LOC, { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}</time></button>`;
}
// Klick in einem Steckbrief: Paket öffnen. true = erledigt.
export function profileClick(e) {
  const b = e.target.closest('[data-prof-pk]');
  if (!b) return false;
  const view = S.view;
  api(`/api/packet?id=${encodeURIComponent(b.dataset.profPk)}&t=${encodeURIComponent(b.dataset.profT)}`)
    .then((r) => { if (S.view === view) openPacket(r.packet); }) // inzwischen woanders: nichts aufmachen
    .catch((err) => toast(err.status === 404 ? T('pk.gone') : err.message));
  return true;
}
