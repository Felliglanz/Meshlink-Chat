/* MeshLink Chat – Protokoll (☰ → Werkzeuge → Protokoll): die letzten Zeilen der Server-Konsole, nur lesend.
   Zum Weitergeben bei Problemen: „Kopieren“ nimmt Zustand + Zeilen als Text mit. Schlüssel, Tokens und Passwörter
   schwärzt schon der Server; Knotennamen und kurze Texte können vorkommen. */

import { LOC, T } from '../core/i18n.js';
import { $, esc, pad } from '../core/util.js';
import { api } from '../core/api.js';
import { ICON, ic } from '../core/icons.js';
import { permHint, toast } from '../ui.js';

let data = null;
let onlyProblems = false;
const stamp = (t) => { const d = new Date(t); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const upTime = (ms) => { const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h} h ${m} min`; };

export function renderLog() {
  const app = $('#app');
  if ($('.view-log', app)) return;
  app.innerHTML = `
    <div class="view view-log">
      <header class="bar">
        <button class="icon-btn" id="back" aria-label="${esc(T('common.back'))}">${ICON.back}</button>
        <div class="bar-title"><h2>${T('log.title')}</h2><div class="sub">${T('log.sub')}</div></div>
        <button class="icon-btn" id="log-refresh" aria-label="${esc(T('common.refresh'))}">${ICON.refresh}</button>
      </header>
      <div class="segments" id="log-seg">
        <button class="seg active" data-f="all">${T('log.all')}</button>
        <button class="seg" data-f="problems">${T('log.problems')}</button>
        <button class="seg" data-copy>${ic('copy')}${T('log.copy')}</button>
      </div>
      <main class="scroll node-page" id="log-body"><div class="empty">${T('stats.loadingShort')}</div></main>
    </div>`;
  $('#back').onclick = () => history.back();
  $('#log-refresh').onclick = load;
  $('#log-seg').onclick = (e) => {
    if (e.target.closest('[data-copy]')) { copy(); return; }
    const f = e.target.closest('[data-f]');
    if (!f) return;
    onlyProblems = f.dataset.f === 'problems';
    document.querySelectorAll('#log-seg [data-f]').forEach((b) => b.classList.toggle('active', b === f));
    draw();
  };
  load();
}

async function load() {
  try { data = await api('/api/log'); draw(); } catch (e) { $('#log-body').innerHTML = `<div class="empty">${esc(permHint(e, ''))}</div>`; }
}

function statusRows(s) {
  return [
    [T('log.sVersion'), `MeshLink ${s.version} · Node ${s.node}`],
    [T('log.sUp'), upTime(s.up)],
    ['MeshMonitor', `${s.mmVersion || '?'} · ${s.mmUrl}`],
    [T('log.sSource'), s.source || '–'],
    [T('log.sConn'), s.connected ? T('log.ok') : `${T('log.down')}${s.error ? `: ${s.error}` : ''}`],
    [T('log.sData'), T('log.sDataVal', { nodes: s.nodes, ch: s.channels, msgs: s.msgs, clients: s.clients })],
    [T('log.sEchoes'), T('log.sEchoesVal', { ch: s.echoesChannel, dm: s.echoesDm })],
    [T('log.sOther'), T('log.sOtherVal', { push: s.push, set: s.settingsPersistent ? T('log.yes') : T('log.no'), adm: s.remoteAdmin ? T('common.on') : T('common.off') })],
  ];
}

function draw() {
  const el = $('#log-body');
  if (!el || !data) return;
  const lines = data.lines.filter((l) => !onlyProblems || l.level !== 'info').slice().reverse();
  el.innerHTML = `
    <section class="card">
      <div class="stat-grid log-status">${statusRows(data.status).map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="hint left">${T('log.note')}</div>
    </section>
    <section class="card log-lines">
      ${lines.length ? lines.map((l) => `<div class="log-line ${l.level}"><time>${stamp(l.t)}</time><span>${esc(l.text)}</span></div>`).join('') : `<div class="muted">${T(onlyProblems ? 'log.noProblems' : 'log.empty')}</div>`}
    </section>`;
}

// Als Text für eine Nachricht oder ein Issue: Zustand oben, dann die Zeilen (älteste zuerst)
async function copy() {
  if (!data) return;
  const text = [
    `MeshLink Chat – ${T('log.title')} (${new Date().toLocaleString(LOC)})`,
    ...statusRows(data.status).map(([k, v]) => `${k}: ${v}`),
    '',
    ...data.lines.filter((l) => !onlyProblems || l.level !== 'info').map((l) => `${stamp(l.t)} ${l.level === 'info' ? '' : `[${l.level}] `}${l.text}`),
  ].join('\n');
  try { await navigator.clipboard.writeText(text); toast(T('log.copied')); } catch { toast(T('mgr.copyFail')); }
}
