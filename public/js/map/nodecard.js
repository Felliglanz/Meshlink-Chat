/* MeshLink Chat – Fenster über der Karte: Node-Steckbrief (Node antippen) und Live-Paket (Spur antippen).
   PC: Panel rechts. Handy: Blatt von unten, halbe Höhe; hochziehen = groß, runterwischen = zu.
   Die Karte (auch Live) läuft darunter weiter. Keine Timer: beim Verlassen der Karte verschwindet das Overlay mit
   der Ansicht, ein noch laufender Abruf wird verworfen. */

import { T } from '../core/i18n.js';
import { ago, compass, distKm, esc, fmtKm } from '../core/util.js';
import { S } from '../core/state.js';
import { ICON, ic } from '../core/icons.js';
import { node } from '../data.js';
import { go } from '../nav.js';
import { canDm, typeOf } from '../views/contacts.js';
import { loadProfile, profileClick, profileHtml } from '../views/profile.js';

let seq = 0; // jüngstes geöffnetes Overlay; ältere Antworten werden verworfen
const ONLINE_MS = 30 * 60000;

let onClose = null;
export function closeNodeCard() {
  seq++;
  document.getElementById('node-card')?.remove();
  document.querySelector('#app .view-map')?.classList.remove('nc-open');
  const cb = onClose; onClose = null; cb?.();
}

// Ein Fenster für beides: Kopf, scrollbarer Inhalt, Knöpfe unten. Die Karte wird dabei nicht verschoben.
export function openMapPanel({ label, head, body, foot = '', onClick, close }) {
  const view = document.querySelector('#app .view-map');
  const mapEl = document.getElementById('map');
  if (!view || !mapEl) return null;
  closeNodeCard();
  const el = document.createElement('aside');
  el.id = 'node-card';
  el.className = 'node-card';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', label);
  el.innerHTML = `
    <div class="nc-grip" aria-hidden="true"><i></i></div>
    <header class="nc-head">
      <div class="nc-title">${head}</div>
      <button class="icon-btn nc-close" data-nc="close" aria-label="${esc(T('common.close'))}">${ICON.close || '✕'}</button>
    </header>
    <div class="nc-body" id="nc-body">${body}</div>
    ${foot ? `<footer class="nc-foot">${foot}</footer>` : ''}`;
  view.appendChild(el);
  view.classList.add('nc-open');
  place(el, mapEl, view);
  el.onclick = (e) => {
    if (e.target.closest('[data-nc="close"]')) { closeNodeCard(); return; }
    onClick?.(e);
  };
  grip(el);
  onClose = close || null;
  return el;
}

// Zuletzt aktiv: Knotenliste oder Paket-Log, was jünger ist
const lastActive = (n, p) => Math.max(n.lastHeard || 0, p?.traffic?.sent?.last || 0, p?.traffic?.relay?.last || 0) || null;
const stateHtml = (last) => { const on = last && Date.now() - last < ONLINE_MS; return `<span class="nc-state ${on ? 'on' : ''}">${esc(on ? T('nc.online') : T('nc.offline'))}</span>`; };

export function openNodeCard(n0) {
  const n = node(n0.id) || n0;
  const t = typeOf(n);
  const me = (S.mapData?.nodes || []).find((x) => x.local);
  const far = me && n.lat != null && me.lat != null ? T('map.fromYou', { km: fmtKm(distKm(me, n)), dir: compass(me, n) }) : '';
  const el = openMapPanel({
    label: n.long || n.short || n.id,
    head: `
        <b>${esc(n.long || n.short || n.id)}</b>
        <small>${t ? `${ic(t.icon)}${esc(t.label)}` : 'Node'} · <span class="nc-st">${stateHtml(n.lastHeard)}</span>${n.id.startsWith('mc:') ? ` · <code>${esc(n.id.slice(3, 11))}</code>` : ''}</small>
        <small><span class="nc-last">${esc(T('nc.lastActive', { ago: ago(n.lastHeard) }))}</span>${n.hops != null ? ` · ${esc(n.hops ? T('common.hops', { n: n.hops }) : T('common.direct'))}` : ''}${n.snr != null ? ` · SNR ${esc(n.snr)}` : ''}</small>
        ${far ? `<small>${ic('pin')}${far}</small>` : ''}`,
    body: `<div class="muted">${esc(T('common.loading'))}</div>`,
    foot: `<button class="sheet-btn primary" data-nc="full">${esc(T('nc.full'))}</button>
      ${canDm(n) ? `<button class="sheet-btn" data-nc="dm">${ic('chat')}${esc(T('contact.send'))}</button>` : ''}`,
    onClick: (e) => {
      if (profileClick(e)) return;
      const a = e.target.closest('[data-nc]')?.dataset.nc;
      if (a === 'full') go('node', n.id);
      else if (a === 'dm') go('chat', `dm:${n.id}`);
    },
  });
  if (!el) return;
  const my = seq;
  loadProfile(n.id).then((p) => {
    if (my !== seq || !el.isConnected) return;
    el.querySelector('#nc-body').innerHTML = profileHtml(p, false);
    const last = lastActive(n, p);
    el.querySelector('.nc-st').innerHTML = stateHtml(last);
    el.querySelector('.nc-last').textContent = T('nc.lastActive', { ago: ago(last) });
  }).catch((e) => {
    if (my !== seq || !el.isConnected) return;
    el.querySelector('#nc-body').innerHTML = `<div class="muted">${esc(e.message)}</div>`;
  });
}

// Lage: PC neben die Karte (nicht über Kopfzeile und Legende); Handy von unten bis zur Navigation, darf die Legende
// verdecken – sonst bliebe auf kleinen Bildschirmen zu wenig Platz.
function place(el, mapEl, view) {
  const wide = mapEl.clientWidth >= 700;
  el.classList.toggle('nc-side', wide);
  el.classList.toggle('nc-sheet', !wide);
  if (wide) {
    el.style.top = `${mapEl.offsetTop + 10}px`;
    el.style.bottom = `${view.clientHeight - (mapEl.offsetTop + mapEl.offsetHeight) + 10}px`;
    return;
  }
  const nav = view.querySelector(':scope > .bottom-nav');
  const bottom = nav ? nav.offsetHeight : 0;
  el.style.top = '';
  el.style.bottom = `${bottom}px`;
  el.style.setProperty('--nc-max', `${view.clientHeight - bottom - mapEl.offsetTop}px`);
}

// Handy: am Griff ziehen – hoch = groß, runter = halb bzw. zu. Nur Zeiger-Ereignisse am Griff selbst.
function grip(el) {
  const g = el.querySelector('.nc-grip');
  const head = el.querySelector('.nc-head');
  let y0 = null;
  const down = (e) => { if (!el.classList.contains('nc-sheet') || e.target.closest('button')) return; y0 = e.clientY; el.classList.add('nc-drag'); e.currentTarget.setPointerCapture?.(e.pointerId); };
  const move = (e) => { if (y0 == null) return; el.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; };
  const up = (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0; y0 = null;
    el.classList.remove('nc-drag'); el.style.transform = '';
    if (Math.abs(dy) < 6) el.classList.toggle('nc-full'); // nur angetippt: groß/halb umschalten
    else if (dy < -40) el.classList.add('nc-full');
    else if (dy > 60) { if (el.classList.contains('nc-full')) el.classList.remove('nc-full'); else closeNodeCard(); }
  };
  for (const h of [g, head]) {
    h.addEventListener('pointerdown', down);
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  }
}
