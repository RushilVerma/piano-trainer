// Difficulty levels: thin a transcribed song down to something playable.
// Rule-based, so the result depends on how good the transcription is.

const CHORD_WINDOW = 0.06; // onsets this close are played "together"

export const LEVELS = {
  // perHand: most notes struck at once. gap: fastest repeat rate per hand, in seconds.
  // span: widest stretch within one chord, in semitones.
  easy:   { label: "Easy",   perHand: 1, gap: { R: 0.35, L: 1.0 }, span: 0 },
  medium: { label: "Medium", perHand: 2, gap: { R: 0.18, L: 0.4 }, span: 12 },
  hard:   { label: "Hard" }, // every note
};

/** Notes need {midi, hand, time, end, velocity}, sorted by time. Returns new objects. */
export function simplify(notes, level) {
  const rule = LEVELS[level];
  if (!rule?.perHand) return notes.map((n) => ({ ...n }));

  const out = [];
  for (const hand of ["R", "L"]) {
    const groups = [];
    for (const n of notes) {
      if (n.hand !== hand) continue;
      const g = groups[groups.length - 1];
      if (g && n.time - g.time < CHORD_WINDOW) g.notes.push(n);
      else groups.push({ time: n.time, notes: [n] });
    }
    // Accented and long chords win when two are too close together.
    for (const g of groups) g.weight = Math.max(...g.notes.map((n) => n.velocity + 0.5 * Math.min(n.end - n.time, 1)));
    const kept = [];
    for (const g of [...groups].sort((a, b) => b.weight - a.weight || a.time - b.time)) {
      if (kept.every((k) => Math.abs(k.time - g.time) >= rule.gap[hand])) kept.push(g);
    }
    kept.sort((a, b) => a.time - b.time);

    kept.forEach((g, i) => {
      // The outer note carries the tune (right hand: top) or the harmony (left hand: bass).
      const ordered = [...g.notes].sort((a, b) => (hand === "R" ? b.midi - a.midi : a.midi - b.midi));
      const anchor = ordered[0];
      const chosen = [anchor];
      for (const n of ordered.slice(1).sort((a, b) => b.velocity - a.velocity)) {
        if (chosen.length >= rule.perHand) break;
        const d = Math.abs(n.midi - anchor.midi);
        if (d > 0 && d <= rule.span) chosen.push(n);
      }
      // Release before the next chord so the hand is free to move.
      const next = kept[i + 1]?.time ?? Infinity;
      for (const n of chosen) out.push({ ...n, end: Math.max(n.time + 0.08, Math.min(n.end, next - 0.03)) });
    });
  }
  return out.sort((a, b) => a.time - b.time || a.midi - b.midi);
}
