/* MeshLink Chat – @-Auswahl im Kanal: „@“ tippen zeigt, wer in DIESEM Kanal geschrieben hat (neueste zuerst),
   Weitertippen filtert, Auswahl setzt „@[Name] “ ein. MeshCore kennt keine Kanal-Mitglieder – „Teilnehmer“ sind die
   Absender aus dem geladenen Verlauf. Nur in Kanälen, eigene Namen ausgeblendet, nichts wird gespeichert. */

import { T } from '../core/i18n.js';
import { $, esc } from '../core/util.js';
import { S } from '../core/state.js';
import { convOf, isMine, isOwnOther } from '../data.js';

const MAX = 8;
// „@abc“ direkt vor dem Cursor (am Anfang oder nach einem Leerzeichen), noch ohne „[“
const TOKEN = /(^|\s)@([^\s@[\]]{0,24})$/u;
const norm = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

let st = null; // { start, list, sel }

// Absender dieses Kanals, neueste zuerst, ohne eigene Namen
function people(conv) {
  const own = new Set([...S.myNames, ...S.otherNames]);
  const seen = new Map();
  for (const m of S.msgs.values()) {
    if (m.dm || m.reaction || convOf(m) !== conv || isMine(m) || isOwnOther(m)) continue;
    const name = (m.name || '').trim();
    if (!name || own.has(name) || name.length > 40) continue;
    if ((seen.get(name) || 0) < m.ts) seen.set(name, m.ts);
  }
  return [...seen].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

function close() {
  st = null;
  $('#mention-list')?.remove();
}

function draw(ta) {
  let el = $('#mention-list');
  if (!st || !st.list.length) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'mention-list';
    el.className = 'mention-list';
    el.setAttribute('role', 'listbox');
    el.onmousedown = (e) => e.preventDefault(); // Fokus bleibt im Eingabefeld
    el.onclick = (e) => { const b = e.target.closest('[data-mi]'); if (b) pick(ta, Number(b.dataset.mi)); };
    $('.composer-wrap')?.appendChild(el);
  }
  el.innerHTML = `<div class="ml-title">${esc(T('mention.title'))}</div>${st.list.map((n, i) => `<button type="button" role="option" class="${i === st.sel ? 'on' : ''}" aria-selected="${i === st.sel}" data-mi="${i}">@${esc(n)}</button>`).join('')}`;
}

function pick(ta, i) {
  const name = st?.list[i];
  if (!name) return;
  const a = ta.selectionStart ?? ta.value.length;
  const ins = `@[${name}] `;
  ta.value = ta.value.slice(0, st.start) + ins + ta.value.slice(a);
  ta.selectionStart = ta.selectionEnd = st.start + ins.length;
  close();
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function update(ta) {
  if (!S.conv?.startsWith('ch:') || ta.selectionStart !== ta.selectionEnd) { close(); return; }
  const before = ta.value.slice(0, ta.selectionStart);
  const m = TOKEN.exec(before);
  if (!m) { close(); return; }
  const q = norm(m[2]);
  const all = people(S.conv);
  // Namensanfang zuerst, dann „enthält“
  const list = [...all.filter((n) => norm(n).startsWith(q)), ...all.filter((n) => !norm(n).startsWith(q) && norm(n).includes(q))].slice(0, MAX);
  const start = before.length - m[2].length - 1;
  st = { start, list, sel: st && st.start === start ? Math.min(st.sel, Math.max(0, list.length - 1)) : 0 };
  draw(ta);
}

// Am Eingabefeld anmelden – vor dem Senden mit Enter, damit Enter/Tab hier zuerst die Auswahl übernehmen
export function setupMention(ta) {
  close();
  ta.addEventListener('input', () => update(ta));
  ta.addEventListener('click', () => update(ta));
  ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) close(); }, 150));
  ta.addEventListener('keydown', (e) => {
    if (!st || !st.list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      st.sel = (st.sel + (e.key === 'ArrowDown' ? 1 : -1) + st.list.length) % st.list.length;
      draw(ta);
    } else if (e.key === 'Enter' || e.key === 'Tab') pick(ta, st.sel);
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
}
