/* MeshLink Chat – Anzeige unter der Nachricht (Scope, Weg, Echos) und Resend. */

import { T } from '../core/i18n.js';
import { esc } from '../core/util.js';
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { ic } from '../core/icons.js';
import { toast, toastCountdown } from '../ui.js';
import { ECHO_WINDOW_MS, echoSince, isMine, isOwnOther, nodeName, relayLabel } from '../data.js';
import { scheduleRender } from '../nav.js';
import { sendText } from './composer.js';

// ------------------------------------------------------------------ Anzeige unter der Nachricht: Scope, Weg, Repeater-Echos
// Scope/Region, mit der eine Nachricht gesendet wurde: Name, sonst Kurzcode; Globus = ohne Scope
export function msgScope(m) {
  const sc = m.scope;
  if (!sc) return null;
  if (sc.name) return { icon: 'lock', text: sc.name, title: T('scope.sentWith', { name: sc.name }) };
  if (sc.code === 0) return { icon: 'globe', text: '', title: T('scope.sentWithout') };
  if (sc.code > 0) return { icon: 'lock', text: `#${sc.code.toString(16)}`, title: T('scope.sentUnknown') };
  return null;
}
export function scopeTag(m) {
  const sc = msgScope(m);
  return sc ? `<span class="msg-scope" title="${esc(sc.title)}">${ic(sc.icon)}${esc(sc.text)}</span>` : '';
}
// Empfangene Nachricht: Weg vom Absender zu uns (Repeater-Kennungen aus dem Paket)
function routeBadge(m) {
  const r = m.route;
  if (!r) return (m.hops != null ? `<span class="hops">${m.hops}↯</span>` : '') + scopeTag(m);
  const n = r.hops.length;
  const fixed = !n && r.route === 'DIRECT';
  const title = n ? T('route.viaTitle', { n, bytes: r.bytes || '?' }) : fixed ? T('route.fixedTitle') : T('route.directTitle');
  return `<button class="heard route" data-heard="${esc(m.id)}" title="${esc(title)}" aria-expanded="${S.expanded.has(m.id)}">↳ ${n ? `${T('common.hops', { n })}${r.bytes ? ` · ${r.bytes}B` : ''}` : fixed ? T('route.fixedShort') : T('common.direct')}</button>${scopeTag(m)}`;
}
function routeList(m) {
  const r = m.route;
  if (!r) return '';
  const rows = r.hops.map((h, i) => `<div class="heard-row"><span class="heard-hop">${i + 1}</span><span class="heard-name">${esc(relayLabel(h))}${h.name ? `<small>${esc(h.hash)}</small>` : ''}</span></div>`).join('');
  const end = (label) => `<div class="heard-row route-end"><span class="heard-hop">•</span><span class="heard-name">${esc(label)}</span></div>`;
  const direct = !r.hops.length ? `<div class="heard-empty">${r.route === 'DIRECT' ? T('route.fixedNote') : T('route.directNote')}</div>` : '';
  return `<div class="heard-list">
    <div class="heard-head">${T('route.toYou')}${r.bytes ? ` · ${T('route.hashBytes', { n: r.bytes })}` : ''}${msgScope(m) ? ` · Scope ${esc(msgScope(m).text || T('scope.none'))}` : ''}</div>
    ${end(nodeName(m.from))}${rows}${direct}${end(T('common.you'))}
    ${r.hops.length ? `<button class="route-map" data-route-map="${esc(m.id)}">${ic('map')}${T('route.showMap')}</button>` : ''}
  </div>`;
}
// ------------------------------------------------------------------ Resend
// "Nochmal senden": echtes Resend über MeshMonitor – gleiche Bytes und gleicher Zeitstempel,
// wer die Nachricht schon hat, verwirft die Kopie. MeshMonitor prüft die Grenzen selbst
// (max. 3×, 30 s Abstand, höchstens 1 Std. alt); die App zeigt den Knopf nur, wenn es passt.
const RESEND_MAX = 3;
export const RESEND_COOLDOWN_MS = 30000;
const RESEND_MAX_AGE_MS = 3600000;
S.resends = new Map(); // msgId -> {n, t} (nur im Speicher)
export function resendInfo(m) {
  if (S.source?.protocol !== 'meshcore' || !isMine(m) || m.reaction || m.id.startsWith('tmp-')) return null;
  const now = Date.now();
  if (now - m.ts > RESEND_MAX_AGE_MS) return null;
  if ((m.dm && m.state === 'delivered') || (m.heard || []).length > 0) return null; // MeshMonitor lehnt beides ab
  const own = S.resends.get(m.id) || { n: 0, t: m.ts };
  // MeshMonitor zählt auch seine automatischen Wiederholungen – sein Stand gilt, wenn er höher ist
  const r = { ...own, n: Math.max(own.n, m.mmResends || 0), t: Math.max(own.t, m.mmLastResend || 0) };
  if (r.n >= RESEND_MAX) return { state: 'max', tries: r.n };
  if (now - r.t < RESEND_COOLDOWN_MS || r.busy) return { state: 'wait', tries: r.n };
  return { state: 'ready', tries: r.n };
}
export function resendButton(m) {
  const r = resendInfo(m);
  return r?.state === 'ready' ? `<button class="resend" data-resend="${esc(m.id)}" title="${esc(T('resend.title'))}">${T('resend.button')}</button>` : '';
}
export async function resend(id) {
  const m = S.msgs.get(id);
  const info = m && resendInfo(m);
  if (info?.state !== 'ready') { toast(info?.state === 'max' ? T('resend.max', { n: RESEND_MAX }) : T('resend.notNow')); return; }
  const r = { n: info.tries, t: Date.now(), busy: true };
  S.resends.set(id, r); scheduleRender();
  try {
    const res = await api('/api/resend', { method: 'POST', body: { id } });
    r.n = res.resendCount ?? r.n + 1;
    r.at = Date.now();
    toast(res.pending ? T('resend.pending') : T('resend.done', { n: r.n, max: RESEND_MAX }));
    setTimeout(scheduleRender, ECHO_WINDOW_MS + 500); // „…“ wieder zur Zahl werden lassen
  } catch (e) {
    if (e.code === 'RESEND_COOLDOWN') {
      // MeshMonitor zählt die 30 s ab dem letzten Senden – auch ab seinem eigenen automatischen Nochmal-Senden,
      // von dem die App nichts weiß. Die Restzeit kommt mit: so lange Knopf weg und mitlaufend anzeigen.
      const wait = Math.min(120, Math.max(1, Number(e.retryAfter) || 30));
      r.busy = false; r.t = Date.now() - RESEND_COOLDOWN_MS + wait * 1000;
      scheduleRender();
      setTimeout(scheduleRender, wait * 1000 + 500);
      toastCountdown((s) => T('resend.cooldown', { s }), wait, T('resend.readyAgain'));
      return;
    }
    if (e.code === 'ALREADY_HEARD' || e.code === 'ALREADY_DELIVERED') {
      r.n = RESEND_MAX; r.busy = false; scheduleRender();
      toast(T(e.code === 'ALREADY_HEARD' ? 'resend.notNeededHeard' : 'resend.notNeededDelivered'));
      return;
    }
    const why = { RESEND_LIMIT: T('resend.whyLimit'), ALREADY_HEARD: T('resend.whyHeard'), ALREADY_DELIVERED: T('resend.whyDelivered'), RESEND_TOO_OLD: T('resend.whyOld'), MESSAGE_NOT_FOUND: T('resend.whyUnknown'), NOT_OWN_MESSAGE: T('resend.whyNotOwn') }[e.code];
    toast(e.status === 403 ? T('common.noSendPerm') : e.code === 'TX_DISABLED' ? T('common.txDisabled') : T('resend.failed', { why: why || e.message }));
    if (why) r.n = RESEND_MAX; // dauerhaft nicht möglich -> Knopf ausblenden
  }
  r.busy = false; r.t = Date.now();
  scheduleRender();
  setTimeout(scheduleRender, RESEND_COOLDOWN_MS + 500);
}

// Eigene Kanalnachricht (und eigene DM, sobald MeshMonitor Repeater kennt): von welchen Repeatern hörbar weitergesendet.
// DM über einen festen Weg: gehörte Kopien stehen in heardDirect (Server trennt nach Routenart, siehe classifyDmEcho).
const heardCount = (m) => (m.heard || []).length + (m.heardDirect || []).length;
export function heardBadge(m) {
  if (!isMine(m) && !isOwnOther(m) && S.source?.protocol === 'meshcore') return routeBadge(m);
  if (S.source?.protocol !== 'meshcore' || !isMine(m) || m.id.startsWith('tmp-')) return '';
  const n = heardCount(m);
  if (m.dm && !n) {
    // DM ohne gehörte Repeater: nach der Zustellung den Weg zum Empfänger zeigen (sonst nichts – stört nur)
    const o = m.outRoute;
    if (!o) return '';
    const k = o.hops.length;
    return `<button class="heard route" data-heard="${esc(m.id)}" title="${esc(T('heard.outTitle'))}" aria-expanded="${S.expanded.has(m.id)}">↪ ${k ? T('common.hops', { n: k }) : o.flood ? 'Flood' : T('common.direct')}</button>`;
  }
  const waiting = !n && Date.now() - echoSince(m) < ECHO_WINDOW_MS;
  const title = n ? T('heard.byTitle', { n }) : waiting ? T('heard.waiting') : T('heard.none');
  return `<button class="heard ${n ? '' : 'heard-none'} ${waiting ? 'heard-wait' : ''}" data-heard="${esc(m.id)}" title="${esc(title)}" aria-expanded="${S.expanded.has(m.id)}">${ic('radio')}${waiting ? '…' : n}</button>`;
}
const snrCell = (snr) => `<span class="heard-snr">${snr != null ? `SNR ${esc(snr)}` : ''}</span>`;
const relayName = (r) => `${esc(relayLabel(r))}${r.name ? `<small>${esc(r.hash)}</small>` : ''}`;
export function heardList(m) {
  if (!S.expanded.has(m.id)) return '';
  if (!isMine(m)) return routeList(m);
  const list = m.heard || [];
  const direct = m.heardDirect || [];
  const out = m.dm ? outRouteList(m) : '';
  if (!list.length && !direct.length && out) return out;
  if (!list.length && !direct.length) return `<div class="heard-list"><div class="heard-empty">${Date.now() - echoSince(m) < ECHO_WINDOW_MS ? T('heard.waiting') : T('heard.noneLong')}</div></div>`;
  // Fester Weg: die Kopie nennt nur den Restweg; gesendet hat der Repeater davor (bekannt, wenn er im Weg steht)
  const directPart = direct.length ? `
    <div class="heard-head">${T('heard.directHead')}</div>
    ${direct.map((d) => `<div class="heard-row"><span class="heard-hop">${ic('radio')}</span><span class="heard-name">${d.via ? relayName(d.via) : esc(T('heard.directVia'))}${d.rest.length ? `<small class="heard-rest">${esc(T('heard.restPath', { path: d.rest.map(relayLabel).join(' › ') }))}</small>` : ''}</span>${snrCell(d.snr)}</div>`).join('')}
    <div class="heard-empty">${T('heard.directNote')}</div>` : '';
  // Flood (und Kanal): mit SNR = selbst gehört; ohne SNR = stand nur im Weg einer gehörten Kopie
  const self = list.filter((r) => r.snr != null);
  const seen = list.filter((r) => r.snr == null);
  const row = (r) => `<div class="heard-row"><span class="heard-hop" title="${esc(T('heard.posTitle'))}">${r.hops ?? '·'}</span><span class="heard-name">${relayName(r)}</span>${snrCell(r.snr)}</div>`;
  const floodPart = list.length ? `
    ${self.length ? `<div class="heard-head">${T('heard.selfHead', { n: self.length })}</div>${self.map(row).join('')}` : ''}
    ${seen.length ? `<div class="heard-head">${T('heard.pathHead', { n: seen.length })}</div>${seen.map(row).join('')}` : ''}
    <div class="heard-empty">${T('heard.posNote')}${m.dm && !m.heardMode ? ` ${T('heard.unsure')}` : ''}</div>` : '';
  return `${out}<div class="heard-list">${directPart}${floodPart}</div>`;
}
// Zugestellte eigene DM: Weg zum Empfänger, wie ihn der Empfänger mit der Bestätigung zurückgemeldet hat
function outRouteList(m) {
  const o = m.outRoute;
  if (!o) return '';
  const to = nodeName(m.to);
  const end = (label) => `<div class="heard-row route-end"><span class="heard-hop">•</span><span class="heard-name">${esc(label)}</span></div>`;
  const rows = o.hops.map((h, i) => `<div class="heard-row"><span class="heard-hop">${i + 1}</span><span class="heard-name">${esc(relayLabel(h))}${h.name ? `<small>${esc(h.hash)}</small>` : ''}</span></div>`).join('');
  const note = o.hops.length ? '' : `<div class="heard-empty">${o.flood ? T('out.floodNote') : T('out.directNote')}</div>`;
  return `<div class="heard-list">
    <div class="heard-head">${T('out.to', { name: esc(to) })}${o.bytes ? ` · ${T('route.hashBytes', { n: o.bytes })}` : ''}</div>
    ${end(T('common.you'))}${rows}${note}${end(to)}
    <div class="heard-empty">${T('out.reported', { name: esc(to) })}</div>
    ${o.hops.length ? `<button class="route-map" data-route-map="${esc(m.id)}">${ic('map')}${T('route.showMap')}</button>` : ''}
    ${o.hops.length ? `<button class="route-map" data-route-reset="${esc(m.id)}">${T('out.reset')}</button>` : ''}
  </div>`;
}
// Pfad zum Empfänger einer DM zurücksetzen (wie auf der Node-Seite); danach geht die nächste DM per Flood
export async function resetDmPath(m) {
  try {
    await api('/api/node/reset-path', { method: 'POST', body: { id: m.to } });
    return true;
  } catch (e) {
    toast(e.status === 403 ? T('common.noPerm', { perm: 'nodes:write' }) : T('path.resetFailed', { msg: e.message }));
    return false;
  }
}
export async function floodResend(id) {
  const m = S.msgs.get(id);
  if (!m || !m.dm || S.conv !== `dm:${m.to}`) return;
  if (!(await resetDmPath(m))) return;
  toast(T('path.resetFlooding'));
  await sendText(m.text);
}
