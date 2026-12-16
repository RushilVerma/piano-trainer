// Loading MIDI and fitting a song to the player's keyboard.
import { simplify } from "./levels.js";
import { Midi } from "https://cdn.jsdelivr.net/npm/@tonejs/midi@2.0.28/+esm";

/** Parse a .mid file into a flat, time-sorted note list plus sustain-pedal spans. */
export function parseMidi(arrayBuffer) {
  const midi = new Midi(arrayBuffer);
  const notes = [];
  const pedal = []; // [{start, end}] sustain held
  let trackIdx = 0;
  for (const track of midi.tracks) {
    if (track.instrument?.percussion || track.channel === 9) continue;
    if (track.notes.length) {
      for (const n of track.notes) {
        notes.push({ midi: n.midi, time: n.time, duration: Math.max(n.duration, 0.05),
                     velocity: n.velocity, track: trackIdx });
      }
      trackIdx++;
    }
    const cc = track.controlChanges?.[64] || [];
    let down = null;
    for (const c of cc) {
      if (c.value >= 0.5 && down === null) down = c.time;
      else if (c.value < 0.5 && down !== null) { pedal.push({ start: down, end: c.time }); down = null; }
    }
    if (down !== null) pedal.push({ start: down, end: midi.duration });
  }
  notes.sort((a, b) => a.time - b.time || a.midi - b.midi);
  pedal.sort((a, b) => a.start - b.start);
  return { notes, pedal, trackCount: trackIdx, name: midi.name || "" };
}

/** How long the note should ring in playback: until key-up, or pedal-up if the pedal is held. */
function soundingEnd(end, pedal) {
  for (const p of pedal) {
    if (p.start > end) break;
    if (end >= p.start && end <= p.end) return p.end;
  }
  return end;
}

/**
 * Apply transpose, fold out-of-range notes by octaves into [low, high], and assign hands.
 * opts: { low, high, transpose, handMode: "split"|"track", split, level }
 */
export function fitSong(song, opts) {
  const { low, high, transpose = 0, handMode = "split", split = 60, level = "hard" } = opts;

  // Track mode: the track with the higher average pitch is the right hand.
  let rightTrack = 0;
  const useTracks = handMode === "track" && song.trackCount >= 2;
  if (useTracks) {
    const sum = {}, cnt = {};
    for (const n of song.notes) { sum[n.track] = (sum[n.track] || 0) + n.midi; cnt[n.track] = (cnt[n.track] || 0) + 1; }
    rightTrack = Number(Object.keys(sum).sort((a, b) => sum[b] / cnt[b] - sum[a] / cnt[a])[0]);
  }

  const out = [];
  let shifted = 0, dropped = 0;
  for (const n of song.notes) {
    const orig = n.midi + transpose;
    let m = orig;
    if (high - low >= 11) {
      while (m < low) m += 12;
      while (m > high) m -= 12;
    }
    if (m < low || m > high) { dropped++; continue; }
    if (m !== orig) shifted++;
    const hand = useTracks ? (n.track === rightTrack ? "R" : "L") : (orig >= split ? "R" : "L");
    const end = n.time + n.duration;
    out.push({ id: out.length, midi: m, orig, shifted: m !== orig, hand, time: n.time, end,
               soundEnd: soundingEnd(end, song.pedal), velocity: n.velocity });
  }
  out.sort((a, b) => a.time - b.time || a.midi - b.midi);
  const total = out.length;
  const kept = simplify(out, level);
  out.length = 0;
  out.push(...kept);
  out.forEach((n, i) => (n.id = i));
  shifted = out.filter((n) => n.shifted).length;
  const duration = out.reduce((d, n) => Math.max(d, n.end), 0);
  const maxLen = out.reduce((d, n) => Math.max(d, n.end - n.time), 0);
  return { notes: out, total, shifted, dropped, duration, maxLen };
}

/** Octave shift (in semitones) that puts the most notes inside the keyboard without folding. */
export function bestOctaveShift(song, low, high, transpose) {
  let best = 0, bestCount = -1;
  for (const k of [0, -12, 12, -24, 24, -36, 36]) {
    let c = 0;
    for (const n of song.notes) { const m = n.midi + transpose + k; if (m >= low && m <= high) c++; }
    if (c > bestCount) { bestCount = c; best = k; }
  }
  return best;
}

/** A short original demo piece so the app works with no file loaded. */
export function demoSong() {
  const notes = [];
  const beat = 0.5;
  const prog = [[48, 55, 64], [45, 52, 60], [41, 48, 57], [43, 50, 59]]; // C Am F G
  const melody = [
    [72, 74, 76, 79, 76, 74, 72, 74], [76, 72, 69, 72, 76, 77, 76, 72],
    [77, 76, 74, 72, 69, 72, 74, 77], [79, 77, 76, 74, 71, 74, 79, 79],
  ];
  for (let rep = 0; rep < 2; rep++) {
    prog.forEach((chord, bar) => {
      const t0 = (rep * 4 + bar) * 8 * beat;
      chord.forEach((m) => notes.push({ midi: m, time: t0, duration: 4 * beat - 0.05, velocity: 0.6, track: 1 }));
      chord.forEach((m) => notes.push({ midi: m, time: t0 + 4 * beat, duration: 4 * beat - 0.05, velocity: 0.55, track: 1 }));
      melody[bar].forEach((m, i) => {
        const len = i === 7 ? 1 : 1;
        notes.push({ midi: m, time: t0 + i * beat, duration: len * beat - 0.04, velocity: 0.8, track: 0 });
      });
    });
  }
  notes.sort((a, b) => a.time - b.time || a.midi - b.midi);
  return { notes, pedal: [], trackCount: 2, name: "Demo" };
}
