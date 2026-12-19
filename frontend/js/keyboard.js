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

// Keyboard models for the Settings search. `keys` picks one of the PRESETS above.
// Key counts come from the makers' specs as I remember them: check yours, and use a
// custom range if it differs.
const MODELS = {
  "Generic": [["88-key piano", 88], ["76-key keyboard", 76], ["73-key keyboard", 73], ["61-key keyboard", 61],
    ["49-key keyboard", 49], ["37-key keyboard", 37], ["32-key keyboard", 32], ["25-key keyboard", 25]],
  "Yamaha": [["PSR-F52", 61], ["P-45", 88], ["P-125", 88], ["P-225", 88], ["PSR-E373", 61], ["PSR-E473", 61], ["PSR-EW310", 76],
    ["PSR-EW410", 76]],
  "Casio": [["CDP-S160", 88], ["PX-S1100", 88], ["CT-S300", 61], ["CT-S1", 61], ["CT-X700", 61], ["LK-S250", 61]],
  "Roland": [["FP-10", 88], ["FP-30X", 88], ["RD-88", 88], ["FA-07", 76], ["GO:KEYS", 61], ["A-49", 49]],
  "Korg": [["B2", 88], ["Kross 2-61", 61], ["microKEY2-61", 61], ["microKEY2-37", 37]],
  "Kawai": [["ES120", 88]],
  "Nord": [["Electro 6D 73", 73], ["Stage 3 73", 73]],
  "Alesis": [["Recital", 88], ["Q61", 61], ["Q49", 49], ["V49", 49], ["V25", 25]],
  "Akai": [["MPK249", 49], ["MPK Mini", 25]],
  "M-Audio": [["Oxygen 61", 61], ["Oxygen 49", 49], ["Keystation Mini 32", 32]],
  "Novation": [["Launchkey 61", 61], ["Launchkey 49", 49], ["Launchkey Mini 25", 25]],
  "Arturia": [["KeyLab 61", 61], ["KeyLab 49", 49], ["MiniLab 3", 25]],
  "Native Instruments": [["Komplete Kontrol S88", 88], ["Komplete Kontrol S61", 61], ["Komplete Kontrol S49", 49]],
};

export const DEFAULT_KEYBOARD = "Yamaha PSR-F52"; // 61 keys

export const KEYBOARD_MODELS = Object.entries(MODELS).flatMap(([brand, list]) =>
  list.map(([name, keys]) => ({ name: brand === "Generic" ? name : `${brand} ${name}`, keys })));

/** Models whose name contains every word typed (any case, ignoring punctuation); `keys` too, so "61" works. */
export function searchKeyboards(text, limit = 50) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "");
  const words = norm(text).split(/\s+/).filter(Boolean);
  const hay = (m) => `${norm(m.name)} ${m.keys} key`;
  return KEYBOARD_MODELS.filter((m) => words.every((w) => hay(m).includes(w))).slice(0, limit);
}
