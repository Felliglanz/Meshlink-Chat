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
  if (best >= head.length * 0.75) at = best;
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

// Luft unter der Höchstlänge, wenn es ohne zusätzlichen Teil geht: volle Pakete sind am längsten in der Luft und gehen
// im Mesh am ehesten verloren (Kollision) – gerade der erste Teil war sonst immer randvoll.
export const SPLIT_RESERVE = 10;

// Kleinste Teil-Länge zwischen lo und hi, mit der der Text in n Teile passt (null = passt nicht)
function smallestLimit(t, lo, hi, n, mode) {
  if (!chunks(t, hi, n, mode)) return null;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (chunks(t, mid, n, mode)) hi = mid; else lo = mid + 1; }
  return hi;
}

// -> null (passt in eine Nachricht oder gar nicht) oder { parts: ['… (1/2)', …], raw: ['…', …] }
// So wenige Teile wie möglich, und die gleichmäßig lang statt „erster voll, Rest im letzten“.
export function splitMessage(text, max, maxParts = SPLIT_MAX_PARTS) {
  const t = String(text || '').trim();
  if (!t || bytes(t) <= max) return null;
  // Erst mit Luft (notfalls ein Teil mehr), nur wenn das nicht in maxParts passt randvoll
  for (const reserve of [SPLIT_RESERVE, 0]) {
    for (let n = 2; n <= maxParts; n++) {
      const cap = max - bytes(suffix(n, n)) - reserve;
      for (const mode of [0, 1, 2]) {
        if (!chunks(t, cap, n, mode)) continue;
        // gleichmäßig: die kleinste Länge, mit der es in n Teile passt (getrennt wird trotzdem an Satzende/Leerzeichen)
        const raw = chunks(t, smallestLimit(t, Math.ceil(bytes(t) / n), cap, n, mode), n, mode);
        return { parts: raw.map((r, i) => r + suffix(i + 1, raw.length)), raw };
      }
    }
  }
  return null;
}
