/* MeshLink Chat – Warum kam meine DM nicht an? Bewertet die Fakten vom Server (/api/dm-diag) in einfachen Sätzen:
   Empfänger still? Repeater auf dem festen Weg still? Hat überhaupt jemand weitergegeben? Dazu der passende nächste
   Schritt. Nur Hinweise aus den vorhandenen Daten – sicher weiß man es im Mesh nie. */

import { T } from '../core/i18n.js';
import { ago, esc } from '../core/util.js';
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { ic } from '../core/icons.js';
import { openSheet, closeSheet, permHint } from '../ui.js';
import { isMine, relayLabel } from '../data.js';
import { floodResend, resend, resendInfo } from './meta.js';

const H = 3600000;
const RECIPIENT_SILENT = 24 * H; // so lange still = vermutlich aus oder außer Reichweite
const REPEATER_SILENT = 6 * H; // Repeater melden sich sonst regelmäßig

// Lohnt die Frage? Fehlgeschlagen oder nach einer Minute noch ohne Bestätigung
export const needsDiag = (m) => S.source?.protocol === 'meshcore' && m.dm && isMine(m) && !m.id.startsWith('tmp-') && m.state !== 'delivered' && (m.state === 'failed' || Date.now() - m.ts > 60000);
export const diagButton = (m) => (needsDiag(m) ? `<button class="resend diag-btn" data-diag="${esc(m.id)}" title="${esc(T('diag.title'))}">${T('diag.button')}</button>` : '');

// Fakten -> { lines: [[icon, text]], verdict: [icon, text], actions: ['flood'|'resend'] }
export function judge(d) {
  const lines = [];
  const now = Date.now();
  const name = d.recipient.name;
  lines.push(['mail', d.state === 'failed' ? (d.resends ? T('diag.failedResends', { n: d.resends }) : T('diag.failed')) : T('diag.open')]);
  // Empfänger
  const rAge = d.recipient.lastHeard ? now - d.recipient.lastHeard : null;
  const recipientSilent = !d.recipient.known || rAge == null || rAge > RECIPIENT_SILENT;
  if (!d.recipient.known) lines.push(['warn', T('diag.recUnknown')]);
  else if (rAge == null) lines.push(['warn', T('diag.recNever', { name })]);
  else lines.push([rAge > RECIPIENT_SILENT ? 'warn' : 'check', T(rAge > RECIPIENT_SILENT ? 'diag.recSilent' : 'diag.recOk', { name, ago: ago(d.recipient.lastHeard) })]);
  // Weg
  const route = d.route;
  const fixed = route && !route.flood && route.hops.length > 0;
  const directNb = route && !route.flood && route.hops.length === 0 && !route.unknownContact;
  if (route?.unknownContact) lines.push(['warn', T('diag.noContact', { name })]);
  else if (route?.flood) lines.push(['info', T('diag.flood')]);
  else if (directNb) lines.push(['info', T('diag.directNb', { name })]);
  else if (fixed) lines.push(['hops', T('diag.route', { path: route.hops.map(relayLabel).join(' › ') })]);
  // Gehört?
  const heardAny = d.heardDirect.length > 0 || d.heard.length > 0;
  // Fester Weg: wer die gehörte Kopie gesendet hat, folgt aus dem Weg (der Repeater vor dem Restweg der Kopie)
  const viaOf = (c) => {
    if (c.via) return c.via;
    if (!fixed) return null;
    const hs = route.hops.map((h) => h.hash); const rest = (c.rest || []).map((h) => h.hash);
    const k = hs.length - rest.length;
    return k >= 1 && rest.every((h, i) => hs[k + i] === h) ? route.hops[k - 1] : null;
  };
  const via0 = d.heardDirect.length ? viaOf(d.heardDirect[0]) : null;
  if (d.heardDirect.length) lines.push(['radio', T('diag.heardDirect', { name: via0 ? relayLabel(via0) : T('heard.directVia') })]);
  else if (d.heard.length) lines.push(['radio', T('diag.heard', { list: d.heard.slice(0, 3).map(relayLabel).join(', ') })]);
  else if (!directNb) lines.push(['warn', T('diag.heardNone')]);
  // Still auf dem Weg: lange nicht gehört – außer, er hat gerade diese DM weitergegeben (oder stand in einer gehörten Kopie)
  const active = new Set([via0?.hash, ...d.heard.map((h) => h.hash), ...d.heardDirect.flatMap((c) => (c.rest || []).map((h) => h.hash))].filter(Boolean));
  const silent = fixed ? route.hops.filter((h) => !active.has(h.hash) && (!h.lastHeard || now - h.lastHeard > REPEATER_SILENT)) : [];
  for (const h of silent) lines.push(['warn', h.id ? (h.lastHeard ? T('diag.hopSilent', { name: relayLabel(h), ago: ago(h.lastHeard) }) : T('diag.hopNever', { name: relayLabel(h) })) : T('diag.hopUnknown', { name: relayLabel(h) })]);
  // Am wahrscheinlichsten …
  let verdict; let actions = [];
  if (recipientSilent && d.recipient.known) { verdict = T('diag.vRecipient', { name }); actions = ['resend']; }
  else if (silent.length) { verdict = T('diag.vRoute', { name: relayLabel(silent[0]) }); actions = ['flood']; }
  else if (fixed && !heardAny) { verdict = T('diag.vFirstHop'); actions = ['flood']; }
  else if (heardAny) { verdict = T('diag.vNoAck'); actions = ['resend', ...(fixed ? ['flood'] : [])]; }
  else if (directNb) { verdict = T('diag.vDirect', { name }); actions = ['resend']; }
  else { verdict = T('diag.vNobody'); actions = ['resend']; }
  return { lines, verdict: ['bolt', verdict], actions };
}

export async function diagnose(m) {
  const d = await api(`/api/dm-diag?id=${encodeURIComponent(m.id)}`);
  return judge(d);
}

// Blatt im Chat: Diagnose + nächster Schritt
export async function openDiag(m) {
  openSheet(`<div class="sheet-title">${T('diag.title')}</div><div class="hint left">${T('ask.thinking')}</div>`);
  let r;
  try { r = await diagnose(m); } catch (e) { openSheet(`<div class="sheet-title">${T('diag.title')}</div><div class="hint left">${esc(permHint(e, 'messages:read'))}</div><button class="sheet-btn cancel" data-close>${T('common.close')}</button>`); return; }
  const canResend = resendInfo(m)?.state === 'ready';
  const btn = { flood: `<button class="sheet-btn primary" data-diag-act="flood">${T('diag.aFlood')}</button>`, resend: canResend ? `<button class="sheet-btn ${r.actions[0] === 'resend' ? 'primary' : 'outline'}" data-diag-act="resend">${T('diag.aResend')}</button>` : '' };
  openSheet(`
    <div class="sheet-title">${T('diag.title')}</div>
    <ul class="diag-list">${r.lines.map(([i, t]) => `<li>${ic(i)}<span>${esc(t)}</span></li>`).join('')}</ul>
    <div class="diag-verdict">${ic(r.verdict[0])}<span>${esc(r.verdict[1])}</span></div>
    ${r.actions.map((a) => btn[a] || '').join('')}
    <div class="hint left">${T('diag.note')}</div>
    <button class="sheet-btn cancel" data-close>${T('common.close')}</button>`, (ev) => {
    const a = ev.target.closest('[data-diag-act]')?.dataset.diagAct;
    if (!a) return;
    closeSheet();
    if (a === 'flood') floodResend(m.id); else resend(m.id);
  });
}
