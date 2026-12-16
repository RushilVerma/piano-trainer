// Piano keyboard models and key geometry.

// Map keys are kept in this display order (plain objects would sort numeric keys ascending).
export const PRESETS = new Map([
  ["88", { label: "88 keys (A0–C8)", low: 21, high: 108 }],
  ["76", { label: "76 keys (E1–G7)", low: 28, high: 103 }],
  ["73", { label: "73 keys (E1–E7)", low: 28, high: 100 }],
  ["61", { label: "61 keys (C2–C7)", low: 36, high: 96 }],
  ["49", { label: "49 keys (C2–C6)", low: 36, high: 84 }],
  ["37", { label: "37 keys (C3–C6)", low: 48, high: 84 }],
  ["32", { label: "32 keys (F2–C5)", low: 41, high: 72 }],
  ["25", { label: "25 keys (C3–C5)", low: 48, high: 72 }],
  ["custom", { label: "Custom range…", low: 36, high: 96 }],

]);

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const BLACK = new Set([1, 3, 6, 8, 10]);

export const isBlack = (m) => BLACK.has(((m % 12) + 12) % 12);
export const pitchClass = (m) => NAMES[((m % 12) + 12) % 12];
export const noteName = (m) => pitchClass(m) + (Math.floor(m / 12) - 1);

/** "C4" / "f#2" / "Bb3" -> MIDI number, or null. */
export function parseNoteName(s) {
  const m = /^\s*([A-Ga-g])([#b]?)(-?\d)\s*$/.exec(s || "");
  if (!m) return null;
  let pc = NAMES.indexOf(m[1].toUpperCase());
  if (m[2] === "#") pc += 1;
  if (m[2] === "b") pc -= 1;
  const midi = (Number(m[3]) + 1) * 12 + pc;
  return midi >= 0 && midi <= 127 ? midi : null;
}

/** Physical keyboards start and end on white keys; widen a custom range to match. */
export function normalizeRange(low, high) {
  if (low > high) [low, high] = [high, low];
  while (isBlack(low)) low--;
  while (isBlack(high)) high++;
  return { low, high };
}

/**
 * Geometry for drawing. Returns { keys: Map<midi,{x,w,black}>, whiteW, low, high }.
 * Black keys sit centred on the boundary between their neighbouring white keys.
 */
export function layoutKeys(low, high, width) {
  const keys = new Map();
  let whites = 0;
  for (let m = low; m <= high; m++) if (!isBlack(m)) whites++;
  const ww = width / whites;
  const bw = ww * 0.58;
  let wi = 0;
  for (let m = low; m <= high; m++) {
    if (isBlack(m)) {
      keys.set(m, { x: wi * ww - bw / 2, w: bw, black: true });
    } else {
      keys.set(m, { x: wi * ww, w: ww, black: false });
      wi++;
    }
  }
  return { keys, whiteW: ww, low, high };
}
