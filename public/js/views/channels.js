/* MeshLink Chat – Kanäle und Scopes verwalten (MeshCore).
   Kanäle anlegen, ändern und löschen schreibt über MeshMonitor auf den Companion. Scopes liegen nur in MeshMonitor:
   Scope je Kanal, Standard-Scope der Quelle und der Katalog bekannter Regionen. */

import { LOC, T } from '../core/i18n.js';
import { $, esc } from '../core/util.js';
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { ICON, ic } from '../core/icons.js';
import { closeSheet, openSheet, permHint, toast } from '../ui.js';
import { channelName } from '../data.js';
import { loadScopes } from '../scope.js';

const KIND_ICON = { public: 'globe', hashtag: 'hash', private: 'lock' };
const kindOf = (c) => c.kind || (c.index === 0 ? 'public' : c.name.startsWith('#') ? 'hashtag' : 'private');
const regions = () => [...new Set([...(S.scopeInfo?.regions || []), ...S.channels.map((c) => c.scope).filter(Boolean)])].sort((a, b) => a.localeCompare(b, LOC));
// Schlüssel: 32 Hex-Zeichen oder Base64 von 16 Byte
const validKey = (v) => /^[0-9a-f]{32}$/i.test(v) || (/^[A-Za-z0-9+/=_-]{22,24}$/.test(v) && (() => { try { return atob(v.replace(/-/g, '+').replace(/_/g, '/')).length === 16; } catch { return false; } })());
const randomKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
// Fehler zeigen; bei fehlendem Recht das richtige nennen (Kanäle: je Platz, Scopes: Konfiguration)
const fail = (e, perm = 'configuration:write') => toast(permHint(e, perm));
const chPerm = (index) => `channel_${index ?? '*'}:write`;

export function renderChannels() {
  const app = $('#app');
  if (!$('.view-channels', app)) {
    app.innerHTML = `
      <div class="view view-channels">
        <header class="bar">
          <button class="icon-btn" id="back" aria-label="${esc(T('common.back'))}">${ICON.back}</button>
          <div class="bar-title"><h2>${T('mgr.title')}</h2><div class="sub">${esc(S.source?.name || '')}</div></div>
        </header>
        <main class="scroll node-page" id="mgr-body"></main>
      </div>`;
    $('#back').onclick = () => history.back();
    $('#mgr-body').onclick = onClick;
    if (!S.scopeInfo) loadScopes();
  }
  draw();
}

function draw() {
  const el = $('#mgr-body');
  if (!el) return;
  if (S.source?.protocol !== 'meshcore') { el.innerHTML = `<div class="empty">${T('ask.mcOnly')}</div>`; return; }
  const def = S.scopeInfo?.defaultScope || '';
  const rows = [...S.channels].sort((a, b) => a.index - b.index).map((c) => {
    const kind = kindOf(c);
    const scope = c.index === 0 ? T('mgr.scopeDefault', { scope: def || T('scope.none') }) : c.scope ? T('mgr.scopeOwn', { scope: c.scope }) : T('mgr.scopeDefault', { scope: def || T('scope.none') });
    return `<button class="mgr-row" data-ch="${c.index}">${ic(KIND_ICON[kind])}<span class="mgr-main"><b>${esc(c.name || channelName(c.index))}</b><small>${esc(T(`mgr.kind.${kind}`))} · ${esc(scope)} · ${T('mgr.slot', { n: c.index })}</small></span>${c.index ? `<span class="mgr-more">${ICON.more}</span>` : ''}</button>`;
  }).join('');
  const regs = S.scopeInfo?.regionList || [];
  el.innerHTML = `
    <section class="card">
      <div class="card-head"><b>${T('list.channels')}</b><small>${T('mgr.count', { n: S.channels.length, num: S.channels.length })}</small></div>
      <div class="mgr-list">${rows}</div>
      <button class="sheet-btn outline" data-mgr="add">${ic('plus')}${T('mgr.add')}</button>
      <div class="hint left">${T('mgr.channelsNote')}</div>
    </section>
    <section class="card">
      <div class="card-head"><b>${T('mgr.scopes')}</b></div>
      <div class="mgr-def"><span>${T('mgr.defaultScope')}<small>${T('mgr.defaultScopeSub')}</small></span><button class="pill" data-mgr="default">${ic(def ? 'lock' : 'globe')}${esc(def || T('scope.none'))}</button></div>
      <div class="sub-head">${T('mgr.regions')}</div>
      <div class="mgr-chips">${regs.map((r) => `<span class="mgr-chip">${esc(r.name)}<button data-region-del="${r.id}" aria-label="${esc(T('mgr.regionDel', { name: r.name }))}">${ICON.close}</button></span>`).join('') || `<span class="muted">${T('mgr.noRegions')}</span>`}</div>
      <form class="mgr-add" id="mgr-region-form"><input class="adm-field" id="mgr-region" maxlength="63" placeholder="${esc(T('mgr.regionPh'))}" autocomplete="off" autocapitalize="off"><button class="pill" type="submit">${T('mgr.regionAdd')}</button></form>
      <div class="hint left">${T('mgr.scopesNote')}</div>
    </section>`;
  $('#mgr-region-form').onsubmit = async (e) => {
    e.preventDefault();
    const v = $('#mgr-region').value.trim().replace(/^#/, '');
    if (!/^[a-z0-9-]{1,63}$/i.test(v)) { toast(T('mgr.scopeBad')); return; }
    try { await api('/api/manage/region', { method: 'POST', body: { name: v } }); toast(T('mgr.regionAdded', { name: v })); await loadScopes(); draw(); } catch (err) { fail(err); }
  };
}

function onClick(e) {
  const del = e.target.closest('[data-region-del]');
  if (del) { deleteRegion(Number(del.dataset.regionDel)); return; }
  const act = e.target.closest('[data-mgr]')?.dataset.mgr;
  if (act === 'add') { openEditor(null); return; }
  if (act === 'default') { openDefaultScope(); return; }
  const row = e.target.closest('[data-ch]');
  if (row) openChannelMenu(Number(row.dataset.ch));
}

function openChannelMenu(index) {
  const c = S.channels.find((x) => x.index === index);
  if (!c) return;
  if (index === 0) { toast(T('mgr.publicFixed')); return; }
  const kind = kindOf(c);
  openSheet(`
    <div class="sheet-title">${esc(c.name || channelName(index))}</div>
    <button class="sheet-btn" data-m="edit">${ic('wrench')}${T('mgr.edit')}</button>
    ${kind === 'private' ? `<button class="sheet-btn" data-m="key">${ic('unlock')}${T('mgr.showKey')}</button>` : ''}
    <button class="sheet-btn danger" data-m="del">${ic('close')}${T('mgr.delete')}</button>
    <button class="sheet-btn cancel" data-close>${T('common.cancel')}</button>`, (ev) => {
    const m = ev.target.closest('[data-m]')?.dataset.m;
    if (m === 'edit') openEditor(c);
    else if (m === 'key') showKey(c);
    else if (m === 'del') confirmDelete(c);
  });
}

// Anlegen (c = null) oder ändern. Art lässt sich nur beim Anlegen wählen.
function openEditor(c) {
  const isNew = !c;
  let kind = c ? kindOf(c) : 'hashtag';
  const def = S.scopeInfo?.defaultScope || '';
  const scopeOpts = (cur) => `<option value="">${esc(T('mgr.scopeDefault', { scope: def || T('scope.none') }))}</option>${regions().map((r) => `<option value="${esc(r)}" ${r === cur ? 'selected' : ''}>${esc(r)}</option>`).join('')}`;
  const body = () => `
    <div class="sheet-title">${isNew ? T('mgr.addTitle') : T('mgr.editTitle', { name: esc(c.name) })}</div>
    ${isNew ? `<div class="mgr-kinds"><button class="seg ${kind === 'hashtag' ? 'active' : ''}" data-kind="hashtag">${ic('hash')}${T('mgr.kind.hashtag')}</button><button class="seg ${kind === 'private' ? 'active' : ''}" data-kind="private">${ic('lock')}${T('mgr.kind.private')}</button></div>
    <div class="hint left">${T(kind === 'hashtag' ? 'mgr.hashtagNote' : 'mgr.privateNote')}</div>` : ''}
    <label class="mgr-label">${T('mgr.name')}<input class="adm-field" id="mgr-name" maxlength="31" autocomplete="off" value="${esc(c?.name || (kind === 'hashtag' ? '#' : ''))}"></label>
    ${kind === 'private' ? `<label class="mgr-label">${T('mgr.key')}<span class="mgr-keyrow"><input class="adm-field" id="mgr-key" autocomplete="off" autocapitalize="off" spellcheck="false" value="${isNew ? randomKey() : ''}" placeholder="${esc(isNew ? '' : T('mgr.keyKeep'))}"><button type="button" class="pill" data-new-key>${T('mgr.keyNew')}</button></span></label>
    <div class="hint left">${T(isNew ? 'mgr.keyNoteNew' : 'mgr.keyNoteEdit')}</div>` : ''}
    <label class="mgr-label">${T('mgr.scope')}<select class="adm-field" id="mgr-scope">${scopeOpts(c?.scope || '')}</select></label>
    <button class="sheet-btn primary" data-save>${T('mgr.save')}</button>
    <button class="sheet-btn cancel" data-close>${T('common.cancel')}</button>`;
  const show = () => openSheet(body(), async (ev) => {
    const k = ev.target.closest('[data-kind]');
    if (k && isNew) { kind = k.dataset.kind; show(); return; }
    if (ev.target.closest('[data-new-key]')) { $('#mgr-key').value = randomKey(); return; }
    const btn = ev.target.closest('[data-save]');
    if (!btn || btn.disabled) return;
    const name = $('#mgr-name').value.trim();
    const key = kind === 'private' ? $('#mgr-key').value.trim() : '';
    if (!name || name === '#') { toast(T('srv.chName')); return; }
    if (key && !validKey(key)) { toast(T('srv.chKey')); return; }
    const body0 = { kind, name, scope: $('#mgr-scope').value || null, ...(isNew ? {} : { index: c.index }), ...(key ? { key } : {}) };
    btn.disabled = true; btn.textContent = T('mgr.saving');
    try {
      const r = await api('/api/manage/channel', { method: 'POST', body: body0 });
      closeSheet();
      toast(T(isNew ? 'mgr.added' : 'mgr.saved', { name }));
      // Neuer privater Kanal: Schlüssel gleich zum Teilen anzeigen
      if (isNew && kind === 'private') showKeyValue(name, key || r.key);
    } catch (err) { btn.disabled = false; btn.textContent = T('mgr.save'); fail(err, chPerm(c?.index)); }
  });
  show();
  setTimeout(() => { const n = $('#mgr-name'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 50);
}

async function showKey(c) {
  try { const r = await api('/api/manage/channel-key', { method: 'POST', body: { index: c.index } }); showKeyValue(c.name, r.key); } catch (err) { fail(err, chPerm(c.index)); }
}
function showKeyValue(name, hex) {
  if (!hex) return;
  const b64 = btoa(String.fromCharCode(...hex.match(/../g).map((h) => parseInt(h, 16))));
  openSheet(`
    <div class="sheet-title">${T('mgr.keyTitle', { name: esc(name) })}</div>
    <div class="hint left">${T('mgr.keyShare')}</div>
    <div class="mgr-keyval"><small>Hex</small><code>${esc(hex)}</code><button class="pill" data-copy="${esc(hex)}">${ic('copy')}${T('mgr.copy')}</button></div>
    <div class="mgr-keyval"><small>Base64</small><code>${esc(b64)}</code><button class="pill" data-copy="${esc(b64)}">${ic('copy')}${T('mgr.copy')}</button></div>
    <button class="sheet-btn cancel" data-close>${T('common.close')}</button>`, (ev) => {
    const b = ev.target.closest('[data-copy]');
    if (b) navigator.clipboard?.writeText(b.dataset.copy).then(() => toast(T('mgr.copied')), () => toast(T('mgr.copyFail')));
  });
}

// Löschen nur mit Eintippen des Namens: der Kanal verschwindet vom Companion, MeshMonitor löscht seine Nachrichten
function confirmDelete(c) {
  const name = c.name || channelName(c.index);
  openSheet(`
    <div class="sheet-title">${T('mgr.delTitle', { name: esc(name) })}</div>
    <div class="hint left">${T('mgr.delText', { name: esc(name) })}</div>
    <input class="adm-field" id="mgr-del" placeholder="${esc(name)}" autocomplete="off">
    <button class="sheet-btn danger" data-go disabled>${T('mgr.delete')}</button>
    <button class="sheet-btn cancel" data-close>${T('common.cancel')}</button>`, async (ev) => {
    const btn = ev.target.closest('[data-go]');
    if (!btn || btn.disabled) return;
    btn.disabled = true; btn.textContent = T('mgr.deleting');
    try { await api('/api/manage/channel-delete', { method: 'POST', body: { index: c.index } }); closeSheet(); toast(T('mgr.deleted', { name })); } catch (err) { btn.disabled = false; btn.textContent = T('mgr.delete'); fail(err, chPerm(c.index)); }
  });
  const inp = $('#mgr-del');
  inp.oninput = () => { $('[data-go]').disabled = inp.value.trim() !== name; };
  inp.focus();
}

function openDefaultScope() {
  const cur = S.scopeInfo?.defaultScope || '';
  const opt = (val, label) => `<button class="sheet-btn scope-opt ${cur === val ? 'active' : ''}" data-def="${esc(val)}"><span>${label}</span>${cur === val ? `<i>${ICON.check}</i>` : ''}</button>`;
  openSheet(`
    <div class="sheet-title">${T('mgr.defaultScope')}</div>
    <div class="hint left">${T('mgr.defaultScopeNote')}</div>
    ${opt('', `${ic('globe')}${T('scope.none')}`)}
    ${regions().map((r) => opt(r, `${ic('lock')}${esc(r)}`)).join('')}
    <button class="sheet-btn cancel" data-close>${T('common.cancel')}</button>`, async (ev) => {
    const b = ev.target.closest('[data-def]');
    if (!b) return;
    try { await api('/api/manage/default-scope', { method: 'POST', body: { scope: b.dataset.def } }); closeSheet(); toast(T('mgr.defaultSet', { scope: b.dataset.def || T('scope.none') })); await loadScopes(); draw(); } catch (err) { fail(err); }
  });
}

async function deleteRegion(id) {
  const r = (S.scopeInfo?.regionList || []).find((x) => x.id === id);
  if (!r) return;
  try { await api('/api/manage/region-delete', { method: 'POST', body: { id } }); toast(T('mgr.regionDeleted', { name: r.name })); await loadScopes(); draw(); } catch (err) { fail(err); }
}
