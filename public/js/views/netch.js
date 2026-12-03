/* MeshLink Chat – Kanäle im Netz (☰, MeshCore): öffentliche Hashtag-Kanäle, die du nicht abonniert hast.
   Der Server prüft Namen gegen echte Pakete der letzten 24 Std. (MAC + Entschlüsselung = sicherer Treffer) und liefert
   Aktivität und die letzten Nachrichten. „Hinzufügen“ legt den Kanal über MeshMonitor auf dem Companion an. */

import { T } from '../core/i18n.js';
import { $, ago, esc, hm, nf } from '../core/util.js';
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { ICON, ic } from '../core/icons.js';
import { closeSheet, openSheet, permHint, toast } from '../ui.js';

let data = null;
let loading = false;
const everyTxt = (ms) => (!ms ? '' : ms < 90000 ? T('stats.everySec', { n: Math.round(ms / 1000) }) : ms < 5400000 ? T('stats.everyMin', { n: Math.round(ms / 60000) }) : T('stats.everyHour', { n: nf(ms / 3600000, ms < 36000000 ? 1 : 0) }));
const scopeTxt = (r) => (r.scopes || []).filter((s) => s.scope && s.scope !== '?').map((s) => s.scope).slice(0, 2).join(', ');

export function renderNetChannels() {
  const app = $('#app');
  if (!$('.view-netch', app)) {
    app.innerHTML = `
      <div class="view view-netch">
        <header class="bar">
          <button class="icon-btn" id="back" aria-label="${esc(T('common.back'))}">${ICON.back}</button>
          <div class="bar-title"><h2>${T('net.title')}</h2><div class="sub">${T('net.sub')}</div></div>
          <button class="icon-btn" id="net-refresh" aria-label="${esc(T('common.refresh'))}">${ICON.refresh}</button>
        </header>
        <main class="scroll node-page" id="net-body"><div class="empty">${T('net.loading')}</div></main>
      </div>`;
    $('#back').onclick = () => history.back();
    $('#net-refresh').onclick = load;
    $('#net-body').onclick = onClick;
    load();
  } else draw();
}

async function load() {
  if (loading) return;
  loading = true;
  try { data = await api(`/api/netchannels?tz=${-new Date().getTimezoneOffset()}`); draw(); }
  catch (e) { const el = $('#net-body'); if (el) el.innerHTML = `<div class="empty">${esc(permHint(e, 'packetmonitor:read'))}</div>`; }
  finally { loading = false; }
}

function namedRow(r) {
  const meta = [T('net.msgs', { n: r.n, num: nf(r.n) }), T('stats.lastAt', { time: ago(r.last) }), r.regular ? everyTxt(r.every) : '', scopeTxt(r) ? `${T('net.scope')} ${scopeTxt(r)}` : ''].filter(Boolean).join(' · ');
  const prev = (r.preview || []).map((p) => `<div class="net-msg"><span class="net-time">${hm(p.ts)}</span>${p.from ? `<b>${esc(p.from)}</b> ` : ''}${esc(p.text)}</div>`).join('');
  return `
    <div class="net-ch">
      <div class="net-top">
        ${ic('hash')}
        <span class="mgr-main"><b>${esc(r.name)}${r.regular ? ` <small class="net-badge">${T('stats.autoBadge')}</small>` : ''}</b><small>${esc(meta)}</small></span>
        <button class="pill primary-pill" data-add="${esc(r.name)}">${ic('plus')}${T('net.add')}</button>
      </div>
      ${prev ? `<div class="net-prev">${prev}</div>` : ''}
      ${r.via === 'mention' ? `<div class="net-via">${T('net.viaMention')}</div>` : ''}
    </div>`;
}

function unknownRow(r) {
  const meta = [T('net.msgs', { n: r.n, num: nf(r.n) }), T('stats.lastAt', { time: ago(r.last) }), r.regular ? everyTxt(r.every) : ''].filter(Boolean).join(' · ');
  return `<button class="mgr-row" data-guess="${esc(r.hash)}" ${r.canGuess ? '' : 'disabled'}>${ic('lock')}<span class="mgr-main"><b>${esc(T('net.unknownName', { hash: r.hash }))}${r.regular ? ` <small class="net-badge">${T('stats.autoBadge')}</small>` : ''}</b><small>${esc(meta)}</small></span>${r.canGuess ? `<span class="mgr-more">${ICON.search}</span>` : ''}</button>`;
}

function draw() {
  const el = $('#net-body');
  if (!el || !data) return;
  if (S.source?.protocol !== 'meshcore') { el.innerHTML = `<div class="empty">${T('ask.mcOnly')}</div>`; return; }
  const own = new Set(S.channels.map((c) => String(c.name || '').toLowerCase()));
  const named = data.named.filter((r) => !own.has(r.name.toLowerCase())); // gerade hinzugefügt
  el.innerHTML = `
    <section class="card">
      <div class="card-head"><b>${T('net.named')}</b><small>${T('net.namedN', { n: named.length, num: named.length })}</small></div>
      ${named.map(namedRow).join('') || `<div class="empty">${T('net.namedNone')}</div>`}
      <div class="hint left">${T('net.namedNote', { n: nf(data.checked), k: nf(data.mentioned) })}</div>
    </section>
    <section class="card">
      <div class="card-head"><b>${T('net.unknown')}</b><small>${T('net.unknownN', { n: data.unknown.length, num: data.unknown.length })}</small></div>
      ${data.unknown.map(unknownRow).join('') || `<div class="empty">${T('net.unknownNone')}</div>`}
      <div class="hint left">${T('net.unknownNote')}</div>
    </section>
    <div class="hint">${T('net.footer', { free: data.free })}${data.truncated ? ` ${T('net.truncated')}` : ''}${data.coverageFrom && data.coverageFrom > data.from + 60000 ? ` ${T('net.coverage', { time: hm(data.coverageFrom) })}` : ''}</div>`;
}

function onClick(e) {
  const add = e.target.closest('[data-add]')?.dataset.add;
  if (add) { confirmAdd(add); return; }
  const g = e.target.closest('[data-guess]');
  if (g && !g.disabled) openGuess(g.dataset.guess);
}

// Hinzufügen schreibt auf den Companion: kurz bestätigen lassen (belegt einen Platz, MeshMonitor speichert ab dann mit)
function confirmAdd(name) {
  openSheet(`
    <div class="sheet-title">${T('net.addTitle', { name: esc(name) })}</div>
    <div class="hint left">${T('net.addText', { free: data?.free ?? '?' })}</div>
    <button class="sheet-btn primary" data-go>${ic('plus')}${T('net.add')}</button>
    <button class="sheet-btn cancel" data-close>${T('common.cancel')}</button>`, async (ev) => {
    const btn = ev.target.closest('[data-go]');
    if (!btn || btn.disabled) return;
    btn.disabled = true; btn.textContent = T('mgr.saving');
    try {
      await api('/api/manage/channel', { method: 'POST', body: { kind: 'hashtag', name } });
      closeSheet();
      toast(T('mgr.added', { name }));
      if (data) data.free = Math.max(0, data.free - 1);
      draw();
    } catch (err) { btn.disabled = false; btn.textContent = T('net.add'); toast(permHint(err, 'channel_*:write')); }
  });
}

// Namen für einen unbekannten Kanal testen (wie in der Statistik): nur gegen echte Pakete
function openGuess(hash) {
  openSheet(`
    <div class="sheet-title">${esc(T('net.unknownName', { hash }))}</div>
    <div class="hint left">${T('net.guessText')}</div>
    <form id="net-guess"><input class="adm-field" id="net-names" placeholder="${esc(T('net.guessPh'))}" autocomplete="off" autocapitalize="off" spellcheck="false"></form>
    <div id="net-guess-out"></div>
    <button class="sheet-btn primary" data-try>${ic('search')}${T('net.guessTry')}</button>
    <button class="sheet-btn cancel" data-close>${T('common.close')}</button>`, async (ev) => {
    if (ev.target.closest('[data-try]')) tryGuess(hash);
  });
  $('#net-guess').onsubmit = (ev) => { ev.preventDefault(); tryGuess(hash); };
  setTimeout(() => $('#net-names')?.focus(), 50);
}
async function tryGuess(hash) {
  const names = $('#net-names')?.value.trim();
  const out = $('#net-guess-out');
  if (!names || !out) return;
  out.innerHTML = `<div class="hint left">${T('net.guessBusy')}</div>`;
  try {
    const r = await api('/api/stats/channel-guess', { method: 'POST', body: { hash, names } });
    if (!r.hits.length) { out.innerHTML = `<div class="hint left">${T('net.guessMiss', { n: r.checked })}</div>`; return; }
    closeSheet();
    toast(T('net.guessHit', { name: `#${r.hits[0].name}` }));
    load();
  } catch (err) { out.innerHTML = `<div class="hint left">${esc(permHint(err, 'packetmonitor:read'))}</div>`; }
}
