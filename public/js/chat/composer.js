/* MeshLink Chat – Eingabe, Emoji-Auswahl, Senden. */

import { T } from '../core/i18n.js';
import { $, enc, esc } from '../core/util.js';
import { load, S, save } from '../core/state.js';
import { api } from '../core/api.js';
import { toast } from '../ui.js';
import { canReactTo, convOf, ECHO_WINDOW_MS, isMine, maxBytes } from '../data.js';
import { scopeKey } from '../scope.js';
import { RESEND_COOLDOWN_MS } from './meta.js';
import { scheduleRender } from '../nav.js';
import { renderReplyBar } from './view.js';
import { splitMessage, SPLIT_MAX_PARTS } from './split.js';
import { setupMention } from './mention.js';

// ------------------------------------------------------------------ Emoji-Auswahl (für PC; auf dem Handy hat die Tastatur Emojis)

const EMOJI_SETS = [
  [T('emoji.smileys'), '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 😉 😊 😇 🥰 😍 😘 😋 😜 🤪 😎 🤓 🥳 🤩 😏 😒 😔 😢 😭 😤 😠 😱 😳 🥺 🤔 🤫 🤭 🙄 😬 😴 🤯 🤠 😷 🤒 🥶 🥵 🤗 👀'],
  [T('emoji.gestures'), '👍 👎 👌 ✌️ 🤞 🤙 👋 🙏 👏 🙌 💪 🤝 ✋ 👊 🫡 🤷 🙋'],
  [T('emoji.hearts'), '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 ❣️ 💯 ✨ 🔥 ⭐ 🎉 🎊'],
  [T('emoji.radio'), '📡 📶 🔋 🪫 ⚡ 🛰️ 📻 📍 🗺️ 🧭 🏠 🚗 🚲 🥾 ⛰️ 🌲 ☀️ 🌧️ ⛈️ ❄️ 🌙'],
  [T('emoji.other'), '☕ 🍺 🍻 🍕 🎂 ✅ ❌ ⚠️ ❓ ❗ 🆘 🆗 🔧 🛠️ 💡 📷 ⏰ 🎵 🐶 🐱 🦆 🇩🇪'],
];
export function toggleEmojiPanel(force) {
  let panel = $('#emoji-panel');
  if (panel && force !== true) { panel.remove(); return; }
  if (panel) return;
  const recent = load('emojiRecent', []);
  panel = document.createElement('div');
  panel.id = 'emoji-panel';
  panel.className = 'emoji-panel';
  panel.innerHTML = [...(recent.length ? [[T('emoji.recent'), recent.join(' ')]] : []), ...EMOJI_SETS]
    .map(([title, list]) => `<div class="ep-title">${esc(title)}</div><div class="ep-grid">${list.split(' ').filter(Boolean).map((e) => `<button type="button" data-ins="${esc(e)}">${esc(e)}</button>`).join('')}</div>`).join('');
  $('.composer-wrap').appendChild(panel);
  panel.onmousedown = (e) => e.preventDefault(); // Fokus/Cursor im Eingabefeld behalten
  panel.onclick = (e) => {
    const b = e.target.closest('[data-ins]');
    if (!b) return;
    insertAtCursor($('#input'), b.dataset.ins);
    const r = [b.dataset.ins, ...load('emojiRecent', []).filter((x) => x !== b.dataset.ins)].slice(0, 16);
    save('emojiRecent', r);
  };
  setTimeout(() => {
    const close = (e) => {
      if (!$('#emoji-panel')) { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); return; }
      if (e.type === 'keydown' ? e.key === 'Escape' : !e.target.closest('#emoji-panel, #emoji-btn')) {
        $('#emoji-panel')?.remove(); document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
  }, 0);
}
// Eigenen Standort (GPS des Geräts) als Text einfügen – der Nutzer sieht ihn vor dem Senden und kann ihn ändern
export function insertLocation() {
  if (!('geolocation' in navigator)) { toast(T('loc.unsupported')); return; }
  if (!window.isSecureContext) { toast(T('loc.https')); return; }
  toast(T('loc.locating'));
  navigator.geolocation.getCurrentPosition((pos) => {
    const { latitude, longitude, accuracy } = pos.coords;
    const txt = `📍 ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
    const ta = $('#input');
    if (!ta) return;
    const sep = ta.value && !/\s$/.test(ta.value) ? ' ' : '';
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    insertAtCursor(ta, sep + txt);
    toast(T('loc.inserted', { m: Math.round(accuracy) }));
  }, (err) => {
    toast(err.code === 1 ? T('loc.denied') : err.code === 3 ? T('loc.timeout') : T('loc.unavailable'));
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
}

function insertAtCursor(ta, text) {
  if (!ta) return;
  const a = ta.selectionStart ?? ta.value.length; const b = ta.selectionEnd ?? a;
  ta.value = ta.value.slice(0, a) + text + ta.value.slice(b);
  ta.selectionStart = ta.selectionEnd = a + text.length;
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

// ------------------------------------------------------------------ Composer & Senden

export function setupComposer() {
  const ta = $('#input');
  const draftKey = `draft:${S.conv}`;
  ta.value = load(draftKey, '');
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; };
  const saveDraft = (v) => { if (v) save(draftKey, v); else try { localStorage.removeItem(`mc.${draftKey}`); } catch { /* egal */ } };
  ta.addEventListener('input', () => { autosize(); updateCount(); saveDraft(ta.value); });
  setupMention(ta); // vor dem Enter-zum-Senden: Enter übernimmt zuerst einen Namen aus der @-Auswahl
  ta.addEventListener('keydown', (e) => {
    const touch = matchMedia('(pointer: coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && !touch) { e.preventDefault(); $('#composer').requestSubmit(); }
  });
  $('#composer').onsubmit = (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    if (enc.encode(text).length > maxBytes(S.conv)) {
      const sp = S.splitLong ? splitMessage(text, maxBytes(S.conv)) : null;
      if (!sp) return;
      sendParts(sp, S.replyTo, S.conv);
    } else sendText(text, S.replyTo);
    ta.value = '';
    saveDraft('');
    S.replyTo = null;
    renderReplyBar();
    autosize();
    updateCount();
    ta.focus();
  };
  requestAnimationFrame(autosize);
  renderSplitBar();
}

export function updateCount() {
  const ta = $('#input');
  if (!ta) return;
  const n = enc.encode(ta.value.trim()).length;
  const max = maxBytes(S.conv);
  const c = $('#count');
  // Zu lang, aber Teilen ist an: vorher zeigen, wie viele Teile es werden
  const sp = n > max && S.splitLong ? splitMessage(ta.value, max) : null;
  c.textContent = sp ? T('split.count', { n: sp.parts.length }) : n > max * 0.6 ? `${n}/${max}` : '';
  c.title = sp ? T('split.countTitle', { n: sp.parts.length, max }) : n > max && S.splitLong ? T('split.tooLong', { n: SPLIT_MAX_PARTS }) : '';
  c.classList.toggle('over', n > max && !sp);
  c.classList.toggle('split', Boolean(sp));
  $('#send').disabled = !n || (n > max && !sp);
}

// Teile nacheinander senden – der nächste erst, wenn der vorige angekommen ist:
//  DM: ✓✓ zugestellt (MeshMonitor wiederholt eine DM ohne ACK selbst bis zu 4×; schickt man derweil schon den
//      nächsten Teil, laufen die Aussendungen durcheinander und die ACKs gehen unter). Fehlgeschlagen = Stopp.
//  Kanal: kein ACK – Ersatz ist das erste Echo eines Repeaters, danach kurz Luft für den Flood. Kein Echo in 30 s = Stopp.
// Bei Stopp oder Abbrechen steht der Rest wieder im Eingabefeld. Über dem Eingabefeld zeigt eine Zeile den Stand.
const CH_ECHO_WAIT_MS = 30000;
const CH_AFTER_ECHO_MS = 5000;
const DM_ACK_WAIT_MS = 180000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let splitJob = null; // { conv, i, n, wait: 'ack'|'echo'|'send', cancel }

export function renderSplitBar() {
  const bar = $('#split-bar');
  if (!bar) return;
  const j = splitJob && splitJob.conv === S.conv ? splitJob : null;
  bar.classList.toggle('hidden', !j);
  if (!j) { bar.innerHTML = ''; return; }
  const txt = j.wait === 'send' ? T('split.barSend', { i: j.i + 1, n: j.n })
    : T(j.wait === 'ack' ? 'split.barAck' : 'split.barEcho', { i: j.i + 1, n: j.n, prev: j.i });
  bar.innerHTML = `<span>${esc(txt)}</span><button type="button" class="pill" id="split-cancel">${esc(T('common.cancel'))}</button>`;
  $('#split-cancel').onclick = () => { if (splitJob) splitJob.cancel = true; };
}

// Die echte Nachricht zu einem gesendeten Teil (die vorläufige Blase wird ersetzt, sobald MeshMonitor sie liefert)
function findSent(text, conv, since) {
  let hit = null;
  for (const m of S.msgs.values()) {
    if (m.id.startsWith('tmp-') || m.text !== text || convOf(m) !== conv || !isMine(m) || m.ts < since - 120000) continue;
    if (!hit || m.ts > hit.ts) hit = m;
  }
  return hit;
}
// Warten, bis der Teil angekommen ist: true = weiter, sonst der Grund für den Stopp ('failed'|'noEcho'|'noAck'|'cancel')
async function waitArrived(text, conv, dm, since) {
  const limit = since + (dm ? DM_ACK_WAIT_MS : CH_ECHO_WAIT_MS);
  while (Date.now() < limit) {
    if (splitJob?.cancel) return 'cancel';
    const m = findSent(text, conv, since);
    if (dm) {
      if (m?.state === 'delivered') return true;
      if (m?.state === 'failed') return 'failed';
    } else if (m && ((m.heard || []).length || (m.heardDirect || []).length)) {
      for (let t = 0; t < CH_AFTER_ECHO_MS; t += 500) { if (splitJob?.cancel) return 'cancel'; await sleep(500); }
      return true;
    }
    await sleep(1000);
  }
  return dm ? 'noAck' : 'noEcho';
}

async function sendParts(sp, replyId, conv) {
  const n = sp.parts.length;
  const dm = conv.startsWith('dm:');
  if (splitJob) { toast(T('split.busy')); restoreRest(conv, sp.raw.join(' ')); return; }
  splitJob = { conv, i: 0, n, wait: 'send', cancel: false };
  renderSplitBar();
  let stop = null;
  let i = 0;
  for (; i < n; i++) {
    splitJob.i = i; splitJob.wait = 'send'; renderSplitBar();
    const since = Date.now();
    const ok = await sendText(sp.parts[i], i === 0 ? replyId : null, false, conv);
    if (ok === false) { stop = 'sendFailed'; break; }
    if (i === n - 1) break;
    splitJob.i = i + 1; splitJob.wait = dm ? 'ack' : 'echo'; renderSplitBar();
    const r = await waitArrived(sp.parts[i], conv, dm, since);
    if (r !== true) { stop = r; i++; break; }
  }
  splitJob = null;
  renderSplitBar();
  if (!stop) return;
  // sendFailed: dieser Teil ging nicht raus -> ab ihm; sonst kam der vorige nicht an -> ab dem nächsten
  restoreRest(conv, sp.raw.slice(i).join(' '));
  toast(T(`split.stop.${stop}`, { i: stop === 'sendFailed' ? i + 1 : i, n }));
}
function restoreRest(conv, rest) {
  const ta = $('#input');
  if (ta && S.conv === conv && !ta.value.trim()) { ta.value = rest; ta.dispatchEvent(new Event('input', { bubbles: true })); }
  else save(`draft:${conv}`, rest);
}

function target(key) { return key.startsWith('dm:') ? { to: key.slice(3) } : { channel: Number(key.slice(3)) }; }

// Rückgabe: true = angenommen, 'pending' = vermutlich gesendet (wird geprüft), false = fehlgeschlagen
export async function sendText(text, replyToId, emoji = false, conv = S.conv) {
  const key = conv;
  const reply = replyToId ? S.msgs.get(replyToId) : null;
  const body = { text, ...target(key) };
  if (key.startsWith('ch:') && S.source?.protocol === 'meshcore') {
    const own = S.scopeOverride[scopeKey(Number(key.slice(3)))];
    if (typeof own === 'string') body.scope = own;
  }
  if (reply?.packetId) body.replyId = reply.packetId;
  if (emoji) body.emoji = true;
  const tid = `tmp-${++S.tmpSeq}`;
  const tmp = {
    id: tid, from: S.me || '__me__', to: body.to || null, channel: body.channel ?? -1, dm: Boolean(body.to),
    text, ts: Date.now(), replyId: body.replyId ?? null, reaction: emoji, emoji: emoji ? text : null, state: 'sending', local: true,
  };
  S.sentIds.add(tid);
  S.pending.set(tid, { text, conv: key, ts: tmp.ts });
  S.msgs.set(tid, tmp);
  scheduleRender();
  try {
    const r = await api('/api/send', { method: 'POST', body });
    if (r.pending) {
      // MeshMonitor hat nicht rechtzeitig geantwortet – meist ist die Nachricht trotzdem draußen. Die Blase wartet,
      // bis sie in MeshMonitor auftaucht (dann ersetzt sie die echte, siehe resolvePending); sonst nach 75 s „fehlgeschlagen“.
      const t = S.msgs.get(tid);
      if (t) t.state = 'checking';
      toast(T('send.checking'));
      setTimeout(() => {
        const x = S.msgs.get(tid);
        if (x?.state !== 'checking') return;
        x.state = 'failed';
        toast(T('send.checkFailed'));
        scheduleRender();
      }, 75000);
      scheduleRender();
      return 'pending';
    }
    if (r.id != null) S.sentIds.add(String(r.id));
    const t = S.msgs.get(tid);
    if (t) t.state = 'sent';
    if (r.id != null && S.msgs.has(String(r.id))) { S.msgs.delete(tid); S.pending.delete(tid); }
    // Knopf "Nochmal" bzw. 📡-Ergebnis rechtzeitig zeigen
    setTimeout(scheduleRender, RESEND_COOLDOWN_MS + 500);
    setTimeout(scheduleRender, ECHO_WINDOW_MS + 500);
  } catch (e) {
    const t = S.msgs.get(tid);
    if (t) t.state = 'failed';
    toast(T('send.failed', { msg: e.message }));
    scheduleRender();
    return false;
  }
  scheduleRender();
  return true;
}

export function sendReaction(msgId, emoji) {
  const m = S.msgs.get(msgId);
  if (!canReactTo(m)) { toast(T('react.notPossible')); return; }
  if (S.source?.protocol !== 'meshcore') { sendText(emoji, msgId, true); return; }
  // Gleiche eigene Reaktion schon da? MeshCore kann Reaktionen nicht zurücknehmen.
  const dup = [...S.msgs.values()].some((r) => r.reaction && String(r.replyId) === m.id && r.emoji === emoji && isMine(r));
  if (dup) { toast(T('react.dup')); return; }
  const tid = `tmp-${++S.tmpSeq}`;
  S.msgs.set(tid, { id: tid, from: S.me || '__me__', to: m.dm ? (isMine(m) ? m.to : m.from) : null, channel: m.channel, dm: m.dm, text: emoji, ts: Date.now(), replyId: m.id, reaction: true, emoji, state: 'sending', local: true });
  S.sentIds.add(tid);
  S.pending.set(tid, { text: emoji, conv: convOf(m), ts: Date.now() });
  scheduleRender();
  api('/api/react', { method: 'POST', body: { id: m.id, emoji } }).then(() => { const t = S.msgs.get(tid); if (t) t.state = 'sent'; }).catch((e) => {
    S.msgs.delete(tid); S.pending.delete(tid); scheduleRender();
    const why = { REACTIONS_OUTBOUND_DISABLED: T('react.outboundOff'), DUPLICATE_REACTION: T('react.dup'), INVALID_EMOJI: T('react.invalid'), MESSAGE_NOT_FOUND: T('react.unknownMsg') }[e.code];
    toast(why || (e.status === 403 ? T('common.noSendPerm') : T('react.failed', { msg: e.message })));
  });
}
