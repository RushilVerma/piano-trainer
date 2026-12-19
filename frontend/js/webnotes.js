// Turning notes from the in-browser transcriber (Spotify Basic Pitch) into the song format that
// the rest of the page uses ({ notes, pedal, trackCount, name }, see parseMidi in song.js).
// No imports, so it can be tested in Node.

const LOWEST = 21;  // A0
const HIGHEST = 108; // C8
const MIN_DURATION = 0.05;

/**
 * notes: [{ pitchMidi, startTimeSeconds, durationSeconds, amplitude }] (Basic Pitch's output).
 * Drops notes off the piano and NaN values, sorts by time, maps loudness (0..1) to velocity.
 */
export function notesToSong(notes, name = "") {
  const out = [];
  for (const n of notes) {
    const midi = Math.round(n.pitchMidi);
    const time = n.startTimeSeconds;
    const duration = n.durationSeconds;
    if (!Number.isFinite(midi) || !Number.isFinite(time) || !Number.isFinite(duration)) continue;
    if (midi < LOWEST || midi > HIGHEST || time < 0) continue;
    const amp = Number.isFinite(n.amplitude) ? Math.min(1, Math.max(0, n.amplitude)) : 0.6;
    out.push({ midi, time, duration: Math.max(duration, MIN_DURATION), velocity: 0.3 + 0.7 * amp, track: 0 });
  }
  out.sort((a, b) => a.time - b.time || a.midi - b.midi);
  return { notes: out, pedal: [], trackCount: out.length ? 1 : 0, name };
}

/** Length of the audio in seconds, for the "too long" check. */
export const MAX_SECONDS = 10 * 60;
