/* MeshLink Chat – Server-Einstellungen (☰ → Einstellungen → Server).
   Harmlose Werte lassen sich hier ändern und gelten sofort; sie liegen im Datenordner des Dienstes, nicht in der .env.
   MeshMonitor-Adresse, Token, Bind-Adresse/Port und das Einschalten der Repeater-Verwaltung bleiben bewusst bei der
   Konsole – die Seite zeigt sie nur an, mit dem Befehl zum Ändern. */

import { T } from '../core/i18n.js';
import { $, esc, nf } from '../core/util.js';
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { ICON, ic } from '../core/icons.js';
import { permHint, toast } from '../ui.js';

const POLL = [2000, 3000, 5000, 10000];
const IDLE = [15000, 30000, 60000, 120000];
const HISTORY = [250, 500, 1000, 2000];
const DAYS = [7, 30, 90, 365];

export function renderSettings() {
  const app = $('#app');
  if ($('.view-settings', app)) return;
  app.innerHTML = `
    <div class="view view-settings">
      <header class="bar">
        <button class="icon-btn" id="back" aria-label="${esc(T('common.back'))}">${ICON.back}</button>
        <div class="bar-title"><h2>${T('set.title')}</h2><div class="sub">MeshLink Chat ${esc(S.version || '')}</div></div>
      </header>
      <main class="scroll node-page" id="set-body"><div class="empty">${T('stats.loadingShort')}</div></main>
    </div>`;
  $('#back').onclick = () => history.back();
  $('#set-body').addEventListener('click', onClick);
  $('#set-body').addEventListener('change', onChange);
  $('#set-body').addEventListener('submit', onSubmit);
  load();
}

let cur = null;
async function load() {
  try { cur = await api('/api/settings'); draw(); } catch (e) { $('#set-body').innerHTML = `<div class="empty">${esc(permHint(e, ''))}</div>`; }
}

function draw() {
  const el = $('#set-body');
  if (!el || !cur) return;
  const f = cur.fields;
  const sec = (s) => nf(s / 1000);
  // Auswahl mit Werten; der Wert aus der .env ist immer dabei und markiert
  const choice = (key, list, fmt) => {
    const vals = [...new Set([...list, f[key].env, f[key].value])].sort((a, b) => a - b);
    return `<select class="adm-field" data-set="${key}">${vals.map((v) => `<option value="${v}" ${v === f[key].value ? 'selected' : ''}>${esc(fmt(v))}${v === f[key].env ? ` · ${esc(T('set.fromEnv'))}` : ''}</option>`).join('')}</select>`;
  };
  const row = (key, label, control, note = '') => `
    <div class="set-row">
      <div class="set-label"><b>${label}</b>${note ? `<small>${note}</small>` : ''}${f[key]?.own ? `<button class="set-reset" data-reset="${key}">${T('set.reset')}</button>` : ''}</div>
      ${control}
    </div>`;
  const text = (key, ph, max) => `<form class="set-text" data-form="${key}"><input class="adm-field" name="v" value="${esc(f[key].value || '')}" placeholder="${esc(ph)}" maxlength="${max}" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="pill" type="submit">${T('mgr.save')}</button></form>`;
  const toggle = (key, on) => `<button class="set-toggle ${on ? 'on' : ''}" data-toggle="${key}" role="switch" aria-checked="${on}"><i></i></button>`;
  const fx = cur.fixed;
  const sources = cur.sources || [];
  el.innerHTML = `
    ${cur.persistent ? '' : `<div class="banner">${T('set.notPersistent')}</div>`}
    <section class="card">
      <div class="card-head"><b>${T('set.secSource')}</b></div>
      ${sources.length > 1 ? row('sourceId', T('set.source'), `<select class="adm-field" data-set="sourceId"><option value="">${esc(T('set.sourcePrimary'))}</option>${sources.map((x) => `<option value="${esc(x.id)}" ${x.id === f.sourceId.value ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`, T('set.sourceNote')) : ''}
      ${row('myName', T('set.myName'), text('myName', T('set.auto'), 40), T('set.myNameNote'))}
      ${row('myNodeId', T('set.myNodeId'), text('myNodeId', T('set.auto'), 70), T('set.myNodeIdNote'))}
    </section>
    <section class="card">
      <div class="card-head"><b>${T('set.secPoll')}</b></div>
      ${row('pollMs', T('set.pollMs'), choice('pollMs', POLL, (v) => T('set.seconds', { n: sec(v) })), T('set.pollNote'))}
      ${row('idlePollMs', T('set.idlePollMs'), choice('idlePollMs', IDLE, (v) => T('set.seconds', { n: sec(v) })))}
      ${row('historyLimit', T('set.historyLimit'), choice('historyLimit', HISTORY, (v) => T('set.messages', { n: nf(v) })), T('set.historyNote'))}
    </section>
    <section class="card">
      <div class="card-head"><b>${T('set.secSecurity')}</b></div>
      ${row('sessionDays', T('set.sessionDays'), choice('sessionDays', DAYS, (v) => T('set.days', { n: v })), T('set.sessionNote'))}
      ${row('trustProxy', T('set.trustProxy'), toggle('trustProxy', f.trustProxy.value), T('set.trustProxyNote'))}
      ${row('pushHosts', T('set.pushHosts'), text('pushHosts', T('set.pushHostsPh'), 500), T('set.pushHostsNote'))}
      ${fx.remoteAdmin ? row('remoteAdminOff', T('set.remoteAdmin'), toggle('remoteAdminOff', !f.remoteAdminOff.value), T('set.remoteAdminNote')) : ''}
    </section>
    <section class="card">
      <div class="card-head"><b>${T('set.secPassword')}</b>${cur.ownPassword ? `<small>${T('set.pwOwn')}</small>` : ''}</div>
      <form class="set-pw" id="set-pw" autocomplete="off">
        <input class="adm-field" type="password" name="old" placeholder="${esc(T('set.pwOld'))}" autocomplete="current-password">
        <input class="adm-field" type="password" name="new" placeholder="${esc(T('set.pwNew'))}" autocomplete="new-password" minlength="8">
        <input class="adm-field" type="password" name="new2" placeholder="${esc(T('set.pwNew2'))}" autocomplete="new-password" minlength="8">
        <button class="sheet-btn primary" type="submit">${T('set.pwChange')}</button>
      </form>
      <div class="hint left">${T('set.pwNote')}</div>
      <button class="sheet-btn outline" data-set-act="logout-all">${ic('logout')}${T('set.logoutAll')}</button>
    </section>
    <section class="card">
      <div class="card-head"><b>${T('set.secFixed')}</b></div>
      <div class="stat-grid set-fixed">
        <div><small>${T('set.mmUrl')}</small><b>${esc(fx.mmUrl)}</b></div>
        <div><small>${T('set.token')}</small><b>${fx.tokenSet ? T('set.tokenSet') : T('set.tokenMissing')}</b></div>
        <div><small>${T('set.bind')}</small><b>${esc(fx.bind)}:${esc(fx.port)}</b></div>
        <div><small>${T('set.remoteAdmin')}</small><b>${fx.remoteAdmin ? T('common.on') : T('common.off')}</b></div>
      </div>
      <div class="hint left">${T('set.fixedNote')}</div>
      <pre class="set-cmd">nano ${esc(fx.envFile)}
${esc(fx.envFile.replace(/\.env$/, 'install.sh'))} --update</pre>
    </section>`;
}

async function saveValues(values, msg = T('set.saved')) {
  try { cur = await api('/api/settings', { method: 'POST', body: { values } }); draw(); toast(msg); } catch (e) { toast(e.message); draw(); }
}
function onChange(e) {
  const s = e.target.closest('[data-set]');
  if (!s) return;
  const k = s.dataset.set;
  saveValues({ [k]: k === 'sourceId' ? s.value : Number(s.value) });
}
async function onSubmit(e) {
  e.preventDefault();
  const form = e.target.closest('[data-form]');
  if (form) { saveValues({ [form.dataset.form]: form.elements.v.value.trim() }); return; }
  if (e.target.id === 'set-pw') {
    const fm = e.target;
    const [old, nw, nw2] = [fm.elements.old.value, fm.elements.new.value, fm.elements.new2.value];
    if (nw.length < 8) { toast(T('set.pwShort')); return; }
    if (nw !== nw2) { toast(T('set.pwMismatch')); return; }
    try { const r = await api('/api/settings/password', { method: 'POST', body: { old, new: nw } }); fm.reset(); toast(r.persistent ? T('set.pwDone') : T('set.pwDoneTemp')); load(); } catch (err) { toast(err.message); }
  }
}
async function onClick(e) {
  const r = e.target.closest('[data-reset]');
  if (r) { saveValues({ [r.dataset.reset]: null }, T('set.resetDone')); return; }
  const t = e.target.closest('[data-toggle]');
  if (t) {
    const k = t.dataset.toggle;
    // Repeater-Verwaltung: der Schalter zeigt „an“, gespeichert wird „abschalten“
    saveValues({ [k]: k === 'remoteAdminOff' ? t.classList.contains('on') : !t.classList.contains('on') });
    return;
  }
  if (e.target.closest('[data-set-act="logout-all"]')) {
    try { await api('/api/settings/logout-all', { method: 'POST' }); toast(T('set.logoutAllDone')); } catch (err) { toast(err.message); }
  }
}
