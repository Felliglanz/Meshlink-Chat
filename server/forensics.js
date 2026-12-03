'use strict';
/*
 * MeshLink Chat – Paket-Forensik für die Statistik. Zerlegt das Rohpaket (raw_hex aus dem Paket-Log von MeshMonitor)
 * wie die MeshCore-Firmware: Kopf (Weg-Art, Paket-Typ), Scope-Kennung (bei TRANSPORT_*), Weg, Nutzlast.
 * Daraus: gleiche Pakete erkennen (Kopien über mehrere Repeater), Kanal-Hash fremder Kanäle, Scope über die
 * bekannten Scope-Namen, Absender/Ziel-Kennungen, Rhythmus (regelmäßig = vermutlich automatisch).
 * Hashtag-Kanäle lassen sich am Namen prüfen: Schlüssel = sha256("#name")[0:16]; bestätigt ist ein Name erst, wenn
 * der Prüfcode (MAC) echter Pakete passt – der 1-Byte-Kanal-Hash allein trifft zufällig 1 von 256.
 * Nichts davon wird gespeichert; alles lebt nur in der jeweiligen Paket-Zählung im Speicher.
 */
const crypto = require('node:crypto');

const TYPE_NAMES = ['REQ', 'RESPONSE', 'TXT_MSG', 'ACK', 'ADVERT', 'GRP_TXT', 'GRP_DATA', 'ANON_REQ', 'PATH', 'TRACE', 'MULTIPART', 'CONTROL', '#12', '#13', '#14', 'RAW_CUSTOM'];
const ROUTE_NAMES = ['TRANSPORT_FLOOD', 'FLOOD', 'DIRECT', 'TRANSPORT_DIRECT'];

// Rohpaket -> { route, type, code1, hashSize, path: [hex], payload: Buffer } oder null
function decodeRaw(hex) {
  if (typeof hex !== 'string' || hex.length < 4 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const b = Buffer.from(hex, 'hex');
  let o = 0;
  const h = b[o++];
  const route = h & 3;
  const type = (h >> 2) & 15;
  let code1 = null;
  if (route === 0 || route === 3) {
    if (o + 4 > b.length) return null;
    code1 = b.readUInt16LE(o); o += 4;
  }
  if (o >= b.length) return null;
  const len = b[o++];
  const path = [];
  let hashSize = 1;
  if (len !== 0xff && type !== 9) { // TRACE: im Weg stehen SNR-Werte, keine Kennungen
    hashSize = (len >> 6) + 1;
    const n = len & 0x3f;
    for (let i = 0; i < n; i++) {
      if (o + hashSize > b.length) return null;
      path.push(b.subarray(o, o + hashSize).toString('hex')); o += hashSize;
    }
  } else if (type === 9 && len !== 0xff) o += len & 0x3f;
  return { route, type, code1, hashSize, path, payload: b.subarray(o) };
}

// Gleiches Paket über verschiedene Wege = gleicher Typ + gleiche Nutzlast (wie der Paket-Hash der Firmware)
const digestOf = (type, payload) => crypto.createHash('sha1').update(Buffer.from([type])).update(payload).digest('hex').slice(0, 12);

// Scope-Kennung (TRANSPORT_*) einem bekannten Scope-Namen zuordnen: HMAC(sha256("#scope")[0:16], Typ + Nutzlast)
function scopeMatcher(names) {
  const keys = [...new Set(names.map((n) => String(n || '').trim().replace(/^#/, '')).filter(Boolean))].slice(0, 40)
    .map((name) => ({ name, key: crypto.createHash('sha256').update(`#${name}`, 'utf8').digest().subarray(0, 16) }));
  return (type, payload, code1) => {
    if (code1 == null) return null;
    for (const k of keys) {
      let c = crypto.createHmac('sha256', k.key).update(Buffer.from([type & 0xff])).update(payload).digest().readUInt16LE(0);
      if (c === 0) c = 1; else if (c === 0xffff) c = 0xfffe;
      if (c === code1) return k.name;
    }
    return '?';
  };
}

// Kanal-Hash (1 Byte) zu einem 16-Byte-Schlüssel und Schlüssel eines Hashtag-Kanals
const channelHashOf = (secret) => crypto.createHash('sha256').update(secret).digest()[0].toString(16).padStart(2, '0');
const hashtagSecret = (name) => crypto.createHash('sha256').update(name.startsWith('#') ? name : `#${name}`, 'utf8').digest().subarray(0, 16);

// Kanal-Paket (GRP_TXT) mit einem Schlüssel prüfen und entschlüsseln: null = passt nicht
function tryGroupText(payload, secret) {
  try {
    if (payload.length < 3 + 16 || payload[0] !== parseInt(channelHashOf(secret), 16)) return null;
    const cipher = payload.subarray(3);
    if (cipher.length % 16) return null;
    const hmacKey = Buffer.alloc(32); Buffer.from(secret).copy(hmacKey);
    const mac = crypto.createHmac('sha256', hmacKey).update(cipher).digest();
    if (mac[0] !== payload[1] || mac[1] !== payload[2]) return null;
    const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(secret).subarray(0, 16), null);
    d.setAutoPadding(false);
    const plain = Buffer.concat([d.update(cipher), d.final()]);
    if (plain.length < 6) return null;
    let end = plain.indexOf(0, 5); if (end < 0) end = plain.length;
    return { ts: plain.readUInt32LE(0) * 1000, text: plain.subarray(5, end).toString('utf8') };
  } catch { return null; }
}

// Häufige Hashtag-Kanäle (für "Name finden"): geprüft wird nur gegen echte Pakete, Treffer sind also sicher
const COMMON_TAGS = ['public', 'test', 'testing', 'ping', 'pingpong', 'pong', 'bot', 'bots', 'echo', 'emergency', 'notfall', 'sos', 'hilfe', 'help',
  'wetter', 'weather', 'news', 'info', 'chat', 'talk', 'general', 'mesh', 'meshcore', 'meshtastic', 'lora', 'offgrid', 'funk', 'amateurfunk', 'hamradio', 'ham',
  'de', 'deutschland', 'germany', 'dach', 'at', 'ch', 'nl', 'be', 'eu', 'europe', 'nrw', 'rheinland', 'ruhr', 'ruhrgebiet', 'ruhrpott', 'sauerland', 'eifel',
  'muensterland', 'niederrhein', 'bergischesland', 'bergisch', 'siegerland', 'ostwestfalen', 'owl', 'westfalen', 'hessen', 'bayern', 'niedersachsen',
  'koeln', 'köln', 'cologne', 'bonn', 'duesseldorf', 'düsseldorf', 'dus', 'essen', 'dortmund', 'bochum', 'wuppertal', 'aachen', 'duisburg', 'muenster',
  'bielefeld', 'solingen', 'hilden', 'haan', 'leverkusen', 'neuss', 'mettmann', 'langenfeld', 'krefeld', 'gladbach', 'moenchengladbach', 'gelsenkirchen',
  'oberhausen', 'hagen', 'siegen', 'paderborn', 'erftstadt', 'bergheim', 'kerpen', 'frechen', 'huerth', 'bruehl', 'pulheim', 'euskirchen', 'dueren',
  'rhein-erft-kreis', 'rhein-sieg', 'rheinsieg', 'erftkreis', 'kreis-mettmann', 'feuerwehr', 'thw', 'drk', 'katastrophenschutz', 'blackout', 'prepper',
  'repeater', 'repeaters', 'admin', 'status', 'telemetry', 'telemetrie', 'sensor', 'sensors', 'iot', 'home', 'smarthome', 'familie', 'family', 'friends',
  'freunde', 'stammtisch', 'treff', 'verein', 'vereinsheim', 'club', 'gaming', 'random', 'offtopic', 'spam', 'fachsimpelei', 'technik', 'dev', 'debug'];

// Rhythmus: Abstände zwischen den Nachrichten. Regelmäßig = die meisten Abstände liegen nah am typischen Abstand.
// -> { n, every (ms, Median), share (Anteil der Abstände ±20 %), regular, hours (aktive Stunden), span }
function rhythm(times) {
  const t = [...times].sort((a, b) => a - b);
  if (t.length < 2) return { n: t.length, every: null, share: 0, regular: false, hours: new Set(t.map((x) => Math.floor(x / 3600000))).size };
  const gaps = [];
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > 5000) gaps.push(t[i] - t[i - 1]); // < 5 s: dieselbe Aussendung
  const hours = new Set(t.map((x) => Math.floor(x / 3600000))).size;
  if (gaps.length < 2) return { n: t.length, every: gaps[0] || null, share: 0, regular: false, hours };
  const s = [...gaps].sort((a, b) => a - b);
  const every = s[Math.floor(s.length / 2)];
  const near = gaps.filter((g) => Math.abs(g - every) <= Math.max(every * 0.2, 30000)).length;
  const share = near / gaps.length;
  return { n: t.length, every, share, regular: t.length >= 6 && share >= 0.6, hours, span: t[t.length - 1] - t[0] };
}


// ---------------------------------------------------------------- Zählung (eine je Statistik-Zeitraum, nur im Speicher)
// Ergänzt die Paket-Zählung des Servers: jede Aufnahme (auch Kopien) und jedes Paket nur einmal.
const CAP = { digests: 100000, keys: 2000, times: 4000, samples: 6, recent: 3 };
const inc = (m, k, n = 1) => { if (m.has(k) || m.size < CAP.keys) m.set(k, (m.get(k) || 0) + n); };

function newForensics(n, tzMin = 0) {
  return { n, tzMin, seen: new Map(), uniq: 0, uniqBucket: Array(n).fill(0), copies: Array(16).fill(0), types: new Map(), chans: new Map(), talkers: new Map(), scopes: new Map(), hashSizes: new Map(), decoded: 0, full: false };
}
const hourOf = (t, tzMin) => new Date(t - tzMin * 60000).getUTCHours();

function typeRow(f, name) {
  let x = f.types.get(name);
  if (!x) { x = { n: 0, uniq: 0, bucket: Array(f.n).fill(0), hopSum: 0, bytes: 0, routes: new Map(), src: new Map(), dst: new Map(), pairs: new Map() }; f.types.set(name, x); }
  return x;
}
function talker(f, key, kind, label) {
  let x = f.talkers.get(key);
  if (!x && f.talkers.size < CAP.keys) { x = { kind, label, times: [], n: 0 }; f.talkers.set(key, x); }
  return x;
}

// p = Paket aus MeshMonitor, b = Balken, scopeOf = scopeMatcher(...)
function addForensics(f, p, t, b, scopeOf) {
  const d = decodeRaw(p.raw_hex);
  const name = d ? TYPE_NAMES[d.type] : (p.payload_type_name ? String(p.payload_type_name) : '?');
  const tr = typeRow(f, name);
  tr.n++;
  if (!d) return;
  f.decoded++;
  const key = digestOf(d.type, d.payload);
  const prev = f.seen.get(key);
  const first = prev == null;
  if (first) { if (f.seen.size < CAP.digests) f.seen.set(key, 1); else f.full = true; } else f.seen.set(key, prev + 1);
  tr.routes.set(ROUTE_NAMES[d.route], (tr.routes.get(ROUTE_NAMES[d.route]) || 0) + 1);
  tr.hopSum += d.path.length;
  if (d.path.length) inc(f.hashSizes, d.hashSize);
  // Kanal-Pakete: Wege und Hops über alle Empfänge (jede Kopie zeigt einen anderen Weg), Zählung je Paket einmal
  const scope = first && d.code1 != null ? scopeOf(d.type, d.payload, d.code1) : null; // null = ohne Scope, '?' = unbekannter Scope
  if ((d.type === 5 || d.type === 6) && d.payload.length >= 3) addChannel(f, d, p, t, b, first, scope);
  if (!first) return;
  // ---- ab hier: jedes Paket nur einmal
  f.uniq++; f.uniqBucket[b]++;
  tr.uniq++; tr.bucket[b]++; tr.bytes += d.payload.length;
  inc(f.scopes, scope ?? '');
  const pl = d.payload;
  if ((d.type <= 2 || d.type === 8) && pl.length >= 2) { // REQ, RESPONSE, TXT_MSG, PATH: Ziel, Absender (je 1 Byte)
    const dst = pl.subarray(0, 1).toString('hex'); const src = pl.subarray(1, 2).toString('hex');
    inc(tr.src, src); inc(tr.dst, dst); inc(tr.pairs, `${src}>${dst}`);
    if (d.type !== 1) { const x = talker(f, `${name}|${src}>${dst}`, name, { src, dst }); if (x) { x.n++; if (x.times.length < CAP.times) x.times.push(t); } }
  } else if (d.type === 7 && pl.length >= 33) { // ANON_REQ: Ziel + voller Schlüssel des Absenders
    const dst = pl.subarray(0, 1).toString('hex'); const pk = pl.subarray(1, 33).toString('hex');
    inc(tr.src, pk); inc(tr.dst, dst);
    const x = talker(f, `ANON_REQ|${pk}>${dst}`, name, { pk, dst }); if (x) { x.n++; if (x.times.length < CAP.times) x.times.push(t); }
  }
}
function addChannel(f, d, p, t, b, first, scope) {
  const pl = d.payload;
  const h = pl.subarray(0, 1).toString('hex');
  let c = f.chans.get(h);
  if (!c && f.chans.size < 256) {
    c = { hash: h, n: 0, rx: 0, bucket: Array(f.n).fill(0), hours: Array(24).fill(0), scopes: new Map(), firstHop: new Map(), lastHop: new Map(), direct: 0, hopSum: 0, sizes: new Map(), data: 0, decrypted: 0, firstTs: t, lastTs: t, times: [], samples: [], recent: [] };
    f.chans.set(h, c);
  }
  if (!c) return;
  c.rx++;
  if (typeof p.plaintext === 'string') c.decrypted++;
  if (d.path.length) { inc(c.firstHop, d.path[0]); inc(c.lastHop, d.path[d.path.length - 1]); } else c.direct++;
  c.hopSum += d.path.length;
  if (!first) return;
  c.n++; c.bucket[b]++; c.hours[hourOf(t, f.tzMin)]++;
  if (d.type === 6) c.data++;
  inc(c.scopes, scope ?? '');
  inc(c.sizes, pl.length - 3);
  if (t < c.firstTs) c.firstTs = t;
  if (t > c.lastTs) c.lastTs = t;
  if (c.times.length < CAP.times) c.times.push(t);
  if (d.type === 5 && c.samples.length < CAP.samples) c.samples.push(Buffer.from(pl));
  // Die neuesten Kanal-Pakete (für die Vorschau in „Kanäle im Netz“): Pakete kommen nicht nach Zeit sortiert an
  if (d.type === 5 && (c.recent.length < CAP.recent || t > c.recent[c.recent.length - 1].t)) {
    c.recent.push({ t, pl: Buffer.from(pl) });
    c.recent.sort((x, y) => y.t - x.t);
    if (c.recent.length > CAP.recent) c.recent.pop();
  }
}
// Kopien zählen erst am Ende: wie oft kam jedes Paket an?
function finishCopies(f) {
  const copies = Array(9).fill(0);
  for (const n of f.seen.values()) copies[Math.min(8, n)]++;
  return copies;
}

// Name eines Hashtag-Kanals prüfen: Treffer nur, wenn MAC + Entschlüsselung bei echten Paketen passen
function verifyNames(samples, names) {
  const hits = [];
  for (const raw of names) {
    const name = String(raw || '').trim().toLowerCase().replace(/^#+/, '').slice(0, 32);
    if (!name || hits.some((h) => h.name === name)) continue;
    const secret = hashtagSecret(name);
    for (const s of samples) {
      const r = tryGroupText(s, secret);
      if (r) { hits.push({ name, sample: r }); break; }
    }
  }
  return hits;
}

// Hashtags in einem Text („kommt mal in #ruhrpott“) -> Namen ohne # (klein), höchstens 31 Byte wie ein Kanalname
function hashtagsIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[^\p{L}\p{N}_&/#@[])#([\p{L}\p{N}][\p{L}\p{N}_-]{0,29})(?![\p{L}\p{N}_-])/gu)) {
    const n = m[1].toLowerCase();
    if (!/^\d+$/.test(n) && Buffer.byteLength(`#${n}`) <= 31) out.add(n);
  }
  return [...out];
}

module.exports = { hashtagsIn, newForensics, addForensics, finishCopies, verifyNames, decodeRaw, digestOf, scopeMatcher, channelHashOf, hashtagSecret, tryGroupText, rhythm, COMMON_TAGS, TYPE_NAMES, ROUTE_NAMES };
