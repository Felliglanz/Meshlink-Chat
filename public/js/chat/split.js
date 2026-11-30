/* MeshLink Chat – lange Nachrichten in Teile zerlegen (☰ → Einstellungen → Lange Nachrichten teilen).
   Jeder Teil passt mit der Nummer „ (1/3)“ in die Höchstlänge in Bytes. Geteilt wird bevorzugt nach einem Satzende,
   sonst an einem Leerzeichen, nur notfalls mitten im Wort – nie mitten in einem Zeichen (Umlaut, Emoji) und nie
   mitten in einer Erwähnung @[Name]. Ohne Abhängigkeiten, damit es sich einzeln testen lässt. */

export const SPLIT_MAX_PARTS = 4;
const enc = new TextEncoder();
const bytes = (s) => enc.encode(s).length;
const suffix = (i, n) => ` (${i}/${n})`;

// Zeichen so, wie man sie sieht (Emoji mit Hautfarbe/Flaggen bleiben ganz)
const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const chars = (s) => (seg ? [...seg.segment(s)].map((x) => x.segment) : Array.from(s));

// Längster Anfang von text mit höchstens limit Bytes, an einer sinnvollen Stelle abgeschnitten
function cut(text, limit, mode) {
  let head = '';
  let used = 0;
  for (const c of chars(text)) {
    const b = bytes(c);
    if (used + b > limit) break;
    head += c; used += b;
  }
  if (head.length === text.length) return head;
  if (!head) return null; // nicht einmal ein Zeichen passt
  let at = head.length;
  // mode 0: Satzende, sonst Leerzeichen · 1: nur Leerzeichen · 2: hart (wenn sonst zu viele Teile)
  let best = -1;
  if (mode === 0) for (const m of head.matchAll(/[.!?…](?=\s)|\n/g)) best = m.index + m[0].length;
  if (best >= head.length * 0.5) at = best;
  else if (mode < 2) {
    const sp = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
    if (sp >= head.length * 0.3) at = sp;
  }
  // Nicht mitten in einer Erwähnung @[Name] trennen: dann vor dem @ trennen
  const part = head.slice(0, at);
  const open = part.lastIndexOf('@[');
  if (open > 0 && part.indexOf(']', open) === -1) at = open;
  return head.slice(0, at);
}

// Teile ohne Nummer für eine gegebene Teil-Länge; null, wenn es nicht in maxParts passt
function chunks(text, limit, maxParts, mode) {
  const out = [];
  let rest = text.trim();
  while (rest) {
    if (out.length >= maxParts) return null;
    const c = cut(rest, limit, mode);
    if (!c || !c.trim()) return null;
    out.push(c.trim());
    rest = rest.slice(c.length).trim();
  }
  return out;
}

// -> null (passt in eine Nachricht oder gar nicht) oder { parts: ['… (1/2)', …], raw: ['…', …] }
export function splitMessage(text, max, maxParts = SPLIT_MAX_PARTS) {
  const t = String(text || '').trim();
  if (!t || bytes(t) <= max) return null;
  // So wenige Teile wie möglich; innerhalb dieser Anzahl die schönste Trennung
  for (let n = 2; n <= maxParts; n++) {
    for (const mode of [0, 1, 2]) {
      const raw = chunks(t, max - bytes(suffix(n, n)), n, mode);
      if (raw) return { parts: raw.map((r, i) => r + suffix(i + 1, raw.length)), raw };
    }
  }
  return null;
}
