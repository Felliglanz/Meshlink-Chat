'use strict';
// Forensik-Ausgabe und „Kanäle im Netz“ (fremde Hashtag-Kanäle).
const fx = require('./forensics');
const { state } = require('./state');
const { mm, str } = require('./upstream');
const { nameForHash, nodeById, nodeForHash, top } = require('./nodes');
const { packetAccs, packetLogStart, packetStats, scopeCandidates } = require('./stats');

// ---------------------------------------------------------------- Forensik-Ausgabe
const tzOf = (q) => { const v = Math.round(Number(q.get('tz'))); return Number.isFinite(v) && Math.abs(v) <= 840 ? v : 0; };
// Kennung (1–3 Byte oder voller Schlüssel) -> { hash, name, id, cands }: Name nur, wenn genau ein Node passt
function hashLabel(h) {
  const k = str(h).toLowerCase();
  const full = k.length === 64 ? nodeById(`mc:${k}`) : null;
  const n = full || nodeForHash(k);
  const cands = full ? 1 : state.nodes.filter((x) => x.id.startsWith('mc:') && x.id.slice(3).toLowerCase().startsWith(k)).length;
  return { hash: k.length === 64 ? k.slice(0, 8) : k, name: n ? n.long || n.short || null : nameForHash(k), id: n?.id || null, cands };
}
const topL = (map, n = 6) => top(map, n).map(([h, c]) => ({ ...hashLabel(h), n: c }));
const scopeRows = (map) => top(map, 6).map(([s, n]) => ({ scope: s, n })); // '' = ohne Scope, '?' = unbekannter Scope
// Bekannte Kanäle: Hash -> Name (aus den Schlüsseln des Companions)
function knownChannelHashes() {
  const m = new Map();
  for (const [idx, hex] of state.channelKeys) {
    if (!/^[0-9a-f]{32}$/i.test(hex)) continue;
    const h = fx.channelHashOf(Buffer.from(hex, 'hex'));
    const name = state.channels.find((c) => c.index === idx)?.name || `#${idx}`;
    m.set(h, [...(m.get(h) || []), { index: idx, name }]);
  }
  return m;
}
// Kanal, Absender und Text eines Pakets für Live-Karte und Paket-Fenster (eine Stelle für beide).
// Kanal: aus der Kennung im Rohpaket – eigener Kanal (Schlüssel des Companions) oder gefundener Hashtag-Name, sonst
// nur die Kennung. Text nur, wenn MeshMonitor das Paket entschlüsseln konnte (eigene Kanäle, eigene DMs).
// Absender: MeshMonitor gibt im Paket-Log nur den Text heraus; den Absender liefert seine Entschlüsseln-Funktion
// (fillSenders, vorher aufrufen). Ohne Treffer bleibt er leer.
// known = knownChannelHashes(), damit eine ganze Seite Pakete den Schlüssel-Hash nur einmal rechnet.
function packetText(pk, known = knownChannelHashes()) {
  const out = { chan: null, sender: null, text: null };
  if (str(pk.payload_type_name) === 'GRP_TXT' || Number(pk.payload_type) === 5) {
    const d = fx.decodeRaw(str(pk.raw_hex).toLowerCase());
    const h = d && d.payload.length ? d.payload[0].toString(16).padStart(2, '0') : null;
    if (h) {
      const own = known.get(h);
      out.chan = own ? { hash: h, name: own.map((c) => c.name).join(' / '), own: true }
        : { hash: h, name: guessedNames.has(h) ? `#${guessedNames.get(h).replace(/^#/, '')}` : null, own: false };
    }
  }
  if (typeof pk.plaintext === 'string' && pk.plaintext) {
    out.sender = pk.id != null ? senders.get(String(pk.id)) || null : null;
    out.text = pk.plaintext.slice(0, 400);
  }
  return out;
}
// Absender eigener Kanal-Nachrichten über MeshMonitors „Paket entschlüsseln“ (POST …/meshcore/packets/decode; sendet
// nichts ins Mesh, Schlüssel bleiben in MeshMonitor). Nur Pakete, die MeshMonitor ohnehin lesen kann (plaintext da),
// jedes nur einmal, höchstens 20 je Aufruf. Nur im Speicher: Paket-ID -> Name, höchstens 500.
// Kennt MeshMonitor die Funktion nicht (404/405), wird sie bis zum Neustart nicht mehr gefragt; andere Fehler: 60 s Pause.
const senders = new Map();
const decodeState = { off: false, pauseUntil: 0 };
const isGroupText = (pk) => str(pk.payload_type_name) === 'GRP_TXT' || Number(pk.payload_type) === 5;
async function fillSenders(pks) {
  if (decodeState.off || Date.now() < decodeState.pauseUntil || !state.source?.id) return;
  const todo = pks.filter((pk) => pk.id != null && isGroupText(pk) && typeof pk.plaintext === 'string' && pk.plaintext
    && /^[0-9a-f]{2,1024}$/i.test(str(pk.raw_hex)) && !senders.has(String(pk.id))).slice(0, 20);
  for (const pk of todo) {
    try {
      const j = await mm(`/api/sources/${encodeURIComponent(state.source.id)}/meshcore/packets/decode`,
        { raw: true, method: 'POST', body: { rawHex: str(pk.raw_hex) }, timeout: 5000 });
      const d = j?.data ?? j;
      senders.set(String(pk.id), d?.decrypted && d.text?.sender ? str(d.text.sender).slice(0, 40) : null);
      while (senders.size > 500) senders.delete(senders.keys().next().value);
    } catch (e) {
      if (e.status === 404 || e.status === 405) { decodeState.off = true; console.log('[decode] MeshMonitor kennt packets/decode nicht – Absender bleiben leer'); }
      else if (e.status === 400) { senders.set(String(pk.id), null); continue; }
      else decodeState.pauseUntil = Date.now() + 60000;
      return;
    }
  }
}
// Gefundene Namen fremder Hashtag-Kanäle (nur im Speicher; Hash -> Name), damit die App sie nicht neu prüfen muss
const guessedNames = new Map();
const guessedVia = new Map(); // Kennung -> wie gefunden: list | mention | test (für den Hinweis in „Kanäle im Netz“)
function forensicsOut(f, from, to) {
  if (!f || !f.decoded) return null;
  const copies = fx.finishCopies(f);
  const known = knownChannelHashes();
  const types = [...f.types].map(([name, x]) => ({
    name, n: x.n, uniq: x.uniq, bucket: x.bucket, hops: x.n ? x.hopSum / x.n : 0, bytes: x.uniq ? Math.round(x.bytes / x.uniq) : 0,
    routes: top(x.routes, 4).map(([r, n]) => ({ r, n })), src: topL(x.src, 5), dst: topL(x.dst, 5),
    pairs: top(x.pairs, 5).map(([k, n]) => { const [a, b] = k.split('>'); return { src: hashLabel(a), dst: hashLabel(b), n }; }),
  })).sort((a, b) => b.n - a.n);
  const chans = [...f.chans.values()].map((c) => {
    const mine = c.decrypted > 0;
    const twins = known.get(c.hash) || [];
    const r = fx.rhythm(c.times);
    let guess = guessedNames.get(c.hash) || null;
    if (!mine && !guess && c.samples.length) {
      const hit = fx.verifyNames(c.samples, fx.COMMON_TAGS)[0];
      if (hit) { guess = hit.name; guessedNames.set(c.hash, guess); if (guessedNames.size > 300) guessedNames.delete(guessedNames.keys().next().value); }
    }
    const sizes = top(c.sizes, 3).map(([b, n]) => ({ b, n }));
    const sample = guess && c.samples.length ? fx.tryGroupText(c.samples[c.samples.length - 1], fx.hashtagSecret(guess)) : null;
    return {
      hash: c.hash, mine, name: mine ? (twins[0]?.name || null) : null, index: mine ? (twins[0]?.index ?? null) : null, twins: mine ? [] : twins.map((t) => t.name), guess, preview: sample ? sample.text.slice(0, 160) : null,
      n: c.n, rx: c.rx, data: c.data, bucket: c.bucket, hours: c.hours, scopes: scopeRows(c.scopes),
      firstHop: topL(c.firstHop, 5), lastHop: topL(c.lastHop, 5), direct: c.direct, hops: c.rx ? c.hopSum / c.rx : 0,
      sizes, sameSize: c.n >= 6 && sizes[0] ? sizes[0].n / c.n : 0,
      first: c.firstTs, last: c.lastTs, every: r.every, regular: r.regular, share: r.share, activeHours: r.hours,
      spanHours: Math.max(1, Math.ceil((Math.min(to, Date.now()) - from) / 3600000)), canGuess: c.samples.length > 0,
    };
  }).sort((a, b) => b.n - a.n);
  // Regelmäßige Sender: Anfragen/DMs zwischen denselben Kennungen in festem Takt (Abfragen, Bots, Telemetrie)
  const talkers = [];
  for (const x of f.talkers.values()) {
    if (x.n < 6) continue;
    const r = fx.rhythm(x.times);
    if (!r.regular) continue;
    talkers.push({ kind: x.kind, src: x.label.pk ? hashLabel(x.label.pk) : hashLabel(x.label.src), dst: hashLabel(x.label.dst), n: x.n, every: r.every, share: r.share, activeHours: r.hours, last: Math.max(...x.times) });
  }
  talkers.sort((a, b) => b.n - a.n);
  // Fremde Kanäle im festen Takt immer mitliefern, auch wenn sie wenig senden (stündliche Bake = wenige Pakete)
  const out = chans.slice(0, 40);
  out.push(...chans.slice(40).filter((c) => !c.mine && c.regular).slice(0, 10));
  return {
    total: [...f.types.values()].reduce((s, x) => s + x.n, 0), decoded: f.decoded, uniq: f.uniq, uniqBucket: f.uniqBucket, copies, full: f.full,
    types, chans: out, foreign: chans.filter((c) => !c.mine).length, talkers: talkers.slice(0, 12),
    scopes: scopeRows(f.scopes), hashSizes: [1, 2, 3].map((b) => ({ bytes: b, n: f.hashSizes.get(b) || 0 })).filter((x) => x.n),
  };
}
// Gespeicherte Paketproben eines fremden Kanals aus den aktuellen Zählungen (nur im Speicher)
// ---------------------------------------------------------------- Kanäle im Netz (☰): fremde Hashtag-Kanäle
// Der Name eines Kanals wird nie gefunkt, nur 1 Byte Kennung. Ein Hashtag-Kanal hat den Schlüssel sha256("#name"),
// darum lassen sich Namen prüfen: passt bei einem echten Paket MAC und Entschlüsselung, ist der Name sicher.
// Geprüft werden häufige Namen, Scopes/Regionen und Hashtags, die in lesbaren Nachrichten erwähnt werden.
// Alles aus dem Paket-Log der letzten 24 Std., frisch berechnet und nur im Speicher.
const tagHashMemo = new Map(); // Name -> Kanal-Kennung (spart das doppelte SHA-256 bei jedem Öffnen)
function tagHash(name) {
  let h = tagHashMemo.get(name);
  if (!h) {
    h = fx.channelHashOf(fx.hashtagSecret(name));
    tagHashMemo.set(name, h);
    if (tagHashMemo.size > 5000) tagHashMemo.delete(tagHashMemo.keys().next().value);
  }
  return h;
}
// "Absender: Text" einer Kanalnachricht trennen
function splitSender(text) {
  const i = text.indexOf(': ');
  return i > 0 && i <= 40 ? { from: text.slice(0, i), text: text.slice(i + 2) } : { from: null, text };
}
async function netChannels(tzMin) {
  const HOUR = 3600000;
  const from = Math.floor((Date.now() - 24 * HOUR) / HOUR) * HOUR; // auf die Stunde: dieselbe Zählung läuft weiter
  const starts = Array.from({ length: 25 }, (_, i) => from + i * HOUR);
  const e = await packetStats(from, Date.now() + HOUR, starts, null, tzMin);
  const f = e.acc.fx;
  const known = knownChannelHashes();
  const ownNames = new Set(state.channels.map((c) => str(c.name).toLowerCase().replace(/^#/, '')).filter(Boolean));
  // Kandidaten: häufige Namen, Scopes/Regionen, schon gefundene Namen und erwähnte Hashtags (eigene Kanäle + fremde Vorschau)
  const mentioned = new Set();
  for (const { msg } of state.msgs.values()) if (!msg.dm) for (const n of fx.hashtagsIn(msg.text)) mentioned.add(n);
  const cands = new Set([...fx.COMMON_TAGS, ...(await scopeCandidates().catch(() => [])).map((n) => n.toLowerCase()), ...guessedNames.values(), ...mentioned]);
  // Eigen = MeshMonitor hat entschlüsselt oder einer deiner Schlüssel passt (gleiche Kennung kann auch fremd sein)
  const ownKeys = new Map();
  for (const [, hex] of state.channelKeys) if (/^[0-9a-f]{32}$/i.test(hex)) { const k = Buffer.from(hex, 'hex'); const h = fx.channelHashOf(k); ownKeys.set(h, [...(ownKeys.get(h) || []), k]); }
  const isOwn = (c) => c.decrypted > 0 || (ownKeys.get(c.hash) || []).some((k) => [...c.samples, ...c.recent.map((r) => r.pl)].some((pl) => fx.tryGroupText(pl, k)));
  const foreign = [...f.chans.values()].filter((c) => c.n > 0 && !isOwn(c));
  const found = new Map(); // Kennung -> Name
  const tryNames = (names, src) => {
    const byHash = new Map();
    for (const n of names) {
      if (!n || ownNames.has(n)) continue;
      const h = tagHash(n);
      byHash.set(h, [...(byHash.get(h) || []), n]);
    }
    for (const c of foreign) {
      if (found.has(c.hash) || !byHash.has(c.hash)) continue;
      const pk = [...c.samples, ...c.recent.map((r) => r.pl)];
      const hit = fx.verifyNames(pk, byHash.get(c.hash))[0];
      if (hit) {
        const via = guessedNames.get(c.hash) === hit.name && guessedVia.get(c.hash) ? guessedVia.get(c.hash) : src(hit.name);
        found.set(c.hash, { name: hit.name, src: via }); guessedNames.set(c.hash, hit.name); guessedVia.set(c.hash, via);
      }
    }
  };
  tryNames(cands, (n) => (mentioned.has(n) ? 'mention' : 'list'));
  // Hashtags aus den Nachrichten der eben gefundenen Kanäle (ein zweiter Durchgang reicht)
  const more = new Set();
  for (const c of foreign) {
    const nm = found.get(c.hash)?.name;
    if (!nm) continue;
    const key = fx.hashtagSecret(nm);
    for (const r of c.recent) { const t = fx.tryGroupText(r.pl, key); if (t) for (const n of fx.hashtagsIn(t.text)) if (!cands.has(n)) more.add(n); }
  }
  if (more.size) tryNames([...more].slice(0, 200), () => 'mention');
  if (guessedNames.size > 300) for (const k of [...guessedNames.keys()].slice(0, guessedNames.size - 300)) { guessedNames.delete(k); guessedVia.delete(k); }
  const row = (c) => {
    const r = fx.rhythm(c.times);
    const hit = found.get(c.hash);
    const out = { hash: c.hash, n: c.n, last: c.lastTs, every: r.every, regular: r.regular, scopes: scopeRows(c.scopes).slice(0, 3), twins: (known.get(c.hash) || []).map((t) => t.name), canGuess: c.samples.length > 0 };
    if (!hit) return out;
    const key = fx.hashtagSecret(hit.name);
    const preview = c.recent.map((x) => fx.tryGroupText(x.pl, key)).filter(Boolean).map((t) => ({ ts: t.ts, ...splitSender(t.text.slice(0, 200)) }));
    return { ...out, name: `#${hit.name}`, via: hit.src, preview };
  };
  const rows = foreign.map(row);
  const named = rows.filter((r) => r.name).sort((a, b) => b.n - a.n);
  const unknown = rows.filter((r) => !r.name).sort((a, b) => b.n - a.n).slice(0, 30);
  const used = new Set(state.channels.map((c) => c.index));
  let free = 0;
  for (let i = 1; i < 40; i++) if (!used.has(i)) free++;
  return { from, named, unknown, checked: cands.size + more.size, mentioned: mentioned.size + more.size, free, truncated: e.truncated, coverageFrom: await packetLogStart().catch(() => null) };
}

function channelSamples(hash) {
  const out = [];
  for (const e of packetAccs.values()) { const c = e.acc.fx?.chans.get(hash); if (c) out.push(...c.samples); }
  return out.slice(0, 20);
}

// Weg einer empfangenen Nachricht mit Repeater-Namen

module.exports = { packetText, fillSenders, knownChannelHashes, tzOf, guessedNames, guessedVia, forensicsOut, netChannels, channelSamples };
