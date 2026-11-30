// Einzelne Bausteine ohne laufenden Server: node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const i18n = require('../server/i18n');
const { createPush, pushHostAllowed } = require('../server/push');

test('i18n.pick: kaputtes Sprach-Cookie wirft nicht und fällt auf Accept-Language zurück', () => {
  const req = { headers: { cookie: 'ml_lang=%E0%A4%A', 'accept-language': 'de-DE,de;q=0.9' } };
  assert.doesNotThrow(() => i18n.pick(req));
  assert.strictEqual(i18n.pick(req), 'de');
  assert.strictEqual(i18n.pick({ headers: { cookie: 'ml_lang=en' } }), 'en');
});

test('Push: nur bekannte Push-Dienste, nur https ohne Port', () => {
  for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/x', 'https://abc.notify.windows.com/w/?token=x']) assert.ok(pushHostAllowed(u), u);
  for (const u of ['https://evil.example/x', 'https://192.168.1.10/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x',
    'https://notify.windows.com.evil.example/x', 'https://xnotify.windows.com/x', 'not a url']) assert.ok(!pushHostAllowed(u), u);
  assert.ok(pushHostAllowed('https://push.example.org/x', ['push.example.org']));
});

test('Push: Abo an fremde Adresse wird abgelehnt', () => {
  const push = createPush({ secret: 'x'.repeat(64), contact: 'mailto:test@example.invalid', stateDir: null, log: { error() {}, log() {} } });
  const keys = { p256dh: 'BAAA', auth: 'AAAA' };
  assert.throws(() => push.add({ endpoint: 'https://192.168.1.10/hook', keys }));
  assert.doesNotThrow(() => push.add({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }));
});

test('Push: Verschlüsselung liefert aes128gcm-Kopf mit Datensatzgröße 4096', () => {
  const push = createPush({ secret: 'y'.repeat(64), contact: 'mailto:test@example.invalid', stateDir: null, log: { error() {}, log() {} } });
  const crypto = require('node:crypto');
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const sub = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const out = push._encrypt(sub, Buffer.from('hallo'));
  assert.strictEqual(out.readUInt32BE(16), 4096);
  assert.strictEqual(out.readUInt8(20), 65);
});

test('Lange Nachrichten teilen: jeder Teil passt, Nummer dran, keine kaputten Zeichen oder Erwähnungen', async () => {
  const { splitMessage } = await import('../public/js/chat/split.js');
  const b = (s) => Buffer.byteLength(s);
  assert.strictEqual(splitMessage('kurz', 145), null, 'passt in eine Nachricht');
  const text = 'Hallo zusammen. Heute Abend teste ich die neuen Repeater auf dem Dachboden, bitte meldet euch kurz. '
    + 'Wer mich hört, schickt bitte ein 👍 und die Anzahl der Hops zurück. Danke an @[Bob Handy] für die Hilfe! Größe ÄÖÜ ß 🇩🇪 Ende.';
  const r = splitMessage(text, 145);
  assert.ok(r && r.parts.length >= 2 && r.parts.length <= 4);
  r.parts.forEach((p, i) => {
    assert.ok(b(p) <= 145, `Teil ${i + 1}: ${b(p)} Bytes`);
    assert.ok(p.endsWith(` (${i + 1}/${r.parts.length})`), p);
    assert.ok(!p.includes('�'));
  });
  assert.strictEqual(r.raw.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '), 'nichts geht verloren');
  assert.ok(r.parts.some((p) => p.includes('@[Bob Handy]')), 'Erwähnung bleibt ganz');
  assert.ok(r.parts.some((p) => p.includes('🇩🇪')), 'Flagge bleibt ganz');
  // Ohne Leerzeichen wird hart getrennt, Emoji bleiben trotzdem ganz
  const emo = splitMessage('😀'.repeat(60), 100);
  assert.ok(emo && emo.parts.every((p) => b(p) <= 100 && !p.includes('�')));
  // Mehr als 4 Teile: nicht teilen
  assert.strictEqual(splitMessage('wort '.repeat(200), 145), null);
});
