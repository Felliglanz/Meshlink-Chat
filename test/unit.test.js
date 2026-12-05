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
  // Luft und gleichmäßig: kein Teil randvoll, wenn es auch anders geht; Teil 1 nicht viel länger als der Rest
  const { SPLIT_RESERVE } = await import('../public/js/chat/split.js');
  for (const len of [170, 260, 400]) {
    const s = splitMessage('Das ist ein Test mit einigen Wörtern. '.repeat(20).slice(0, len), 140);
    assert.ok(s.parts.every((p) => b(p) <= 140 - SPLIT_RESERVE), `${len}: ${s.parts.map(b)}`);
    assert.ok(b(s.parts[0]) - Math.min(...s.parts.map(b)) < 45, `${len}: ${s.parts.map(b)}`);
  }
  // Mehr als 4 Teile: nicht teilen
  assert.strictEqual(splitMessage('wort '.repeat(200), 145), null);
});

test('Paket-Forensik: Rohpaket zerlegen, Kopien, Scope, Kanal-Name prüfen, Takt', () => {
  const crypto = require('node:crypto');
  const fx = require('../server/forensics');
  // Kanal-Paket wie die Firmware: AES-128-ECB + 2 Byte HMAC über den Geheimtext
  const secret = fx.hashtagSecret('#bonn');
  const plain = Buffer.alloc(32); plain.writeUInt32LE(1700000000, 0); plain.write('Anna: Hallo Bonn', 5);
  const ci = crypto.createCipheriv('aes-128-ecb', secret, null); ci.setAutoPadding(false);
  const cipher = Buffer.concat([ci.update(plain), ci.final()]);
  const hk = Buffer.alloc(32); secret.copy(hk);
  const payload = Buffer.concat([Buffer.from([parseInt(fx.channelHashOf(secret), 16)]), crypto.createHmac('sha256', hk).update(cipher).digest().subarray(0, 2), cipher]);
  // TRANSPORT_FLOOD mit Scope "de-nord", 2 Hops à 1 Byte
  const k = crypto.createHash('sha256').update('#de-nord').digest().subarray(0, 16);
  const code = crypto.createHmac('sha256', k).update(Buffer.from([5])).update(payload).digest().readUInt16LE(0);
  const raw = (path) => Buffer.concat([Buffer.from([(5 << 2) | 0, code & 0xff, code >> 8, 0, 0, path.length, ...path]), payload]).toString('hex');
  const d = fx.decodeRaw(raw([0x5c, 0xb4]));
  assert.strictEqual(d.type, 5); assert.strictEqual(d.route, 0); assert.deepStrictEqual(d.path, ['5c', 'b4']);
  assert.strictEqual(fx.scopeMatcher(['de', 'de-nord'])(d.type, d.payload, d.code1), 'de-nord');
  assert.strictEqual(fx.scopeMatcher(['nl'])(d.type, d.payload, d.code1), '?');
  // Name: nur der richtige passt (Prüfcode), der Text kommt mit
  const hits = fx.verifyNames([d.payload], ['koeln', '#Bonn', 'test']);
  assert.deepStrictEqual(hits.map((h) => h.name), ['bonn']);
  assert.strictEqual(hits[0].sample.text, 'Anna: Hallo Bonn');
  assert.strictEqual(fx.decodeRaw('zz'), null);
  // Zählung: dasselbe Paket über zwei Wege = 1 Paket, 2 Empfänge; Kanal mit Scope
  const f = fx.newForensics(1);
  const sc = fx.scopeMatcher(['de-nord']);
  fx.addForensics(f, { raw_hex: raw([0x5c, 0xb4]) }, 1000, 0, sc);
  fx.addForensics(f, { raw_hex: raw([0x5c, 0x7a, 0xb3]) }, 1500, 0, sc);
  assert.strictEqual(f.uniq, 1); assert.strictEqual(f.decoded, 2);
  assert.deepStrictEqual(fx.finishCopies(f).slice(0, 3), [0, 0, 1]);
  const c = f.chans.get(fx.channelHashOf(secret));
  assert.strictEqual(c.n, 1); assert.strictEqual(c.rx, 2); assert.strictEqual(c.scopes.get('de-nord'), 1);
  assert.strictEqual(c.firstHop.get('5c'), 2);
  // Takt: alle 10 Min. = regelmäßig; zufällig = nicht
  const reg = fx.rhythm(Array.from({ length: 20 }, (_, i) => i * 600000 + (i % 3) * 5000));
  assert.ok(reg.regular && Math.abs(reg.every - 600000) < 20000, JSON.stringify(reg));
  assert.ok(!fx.rhythm([0, 60000, 900000, 1000000, 4000000, 4100000, 9000000, 9500000]).regular);
});

test('Kanäle im Netz: Hashtags in Nachrichten erkennen', () => {
  const fx = require('../server/forensics');
  assert.deepEqual(fx.hashtagsIn('kommt mal in #Ruhrpott, oder #köln! nicht #12, a#b, @[#x], https://x.de/#anker'), ['ruhrpott', 'köln']);
  assert.deepEqual(fx.hashtagsIn('#a #a #b-c_d'), ['a', 'b-c_d']);
  assert.deepEqual(fx.hashtagsIn(`#${'x'.repeat(40)}`), []);
});
