// The voices (sounds) the keys can have. Plain data, so it can be tested without a browser.
//
// - `sampler`: recorded grand piano (loaded from the internet on first use).
// - otherwise a Tone.js synthesizer: `voice` is the Tone synth class, `options` its settings,
//   `filter` an optional low-pass cutoff in Hz, `gain` a level trim in dB so the voices are about equally loud.
// Gains and envelopes were set by ear for a plain, keyboard-like result; they do not copy any real keyboard.

export const VOICES = [
  { id: "piano", label: "Grand Piano", sampler: true, gain: 0 },
  { id: "epiano", label: "Electric Piano", voice: "FMSynth", gain: -3, options: {
    harmonicity: 3.01, modulationIndex: 12, oscillator: { type: "sine" }, modulation: { type: "sine" },
    envelope: { attack: 0.002, decay: 1.4, sustain: 0.1, release: 1.2 },
    modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0, release: 0.3 } } },
  { id: "organ", label: "Organ", voice: "Synth", gain: -14, options: {
    oscillator: { type: "custom", partials: [1, 0.8, 0.5, 0.4, 0.2, 0.1] },
    envelope: { attack: 0.01, decay: 0.05, sustain: 1, release: 0.08 } } },
  { id: "strings", label: "Strings", voice: "Synth", gain: -10, filter: 3000, options: {
    oscillator: { type: "fatsawtooth", count: 3, spread: 20 },
    envelope: { attack: 0.45, decay: 0.2, sustain: 0.85, release: 1.3 } } },
  { id: "brass", label: "Brass", voice: "Synth", gain: -12, filter: 1800, options: {
    oscillator: { type: "sawtooth" }, envelope: { attack: 0.05, decay: 0.2, sustain: 0.7, release: 0.25 } } },
  { id: "lead", label: "Synth Lead", voice: "Synth", gain: -11, filter: 5000, options: {
    oscillator: { type: "fatsquare", count: 2, spread: 12 },
    envelope: { attack: 0.01, decay: 0.1, sustain: 0.6, release: 0.35 } } },
  { id: "pad", label: "Synth Pad", voice: "Synth", gain: -9, filter: 1400, options: {
    oscillator: { type: "fatsawtooth", count: 3, spread: 30 },
    envelope: { attack: 0.9, decay: 0.5, sustain: 0.8, release: 2.2 } } },
  { id: "harpsichord", label: "Harpsichord", voice: "Synth", gain: -9, filter: 5500, options: {
    oscillator: { type: "sawtooth" }, envelope: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.15 } } },
  { id: "bells", label: "Bells", voice: "FMSynth", gain: -3.5, options: {
    harmonicity: 8, modulationIndex: 2, oscillator: { type: "sine" }, modulation: { type: "square" },
    envelope: { attack: 0.001, decay: 2.2, sustain: 0, release: 2 },
    modulationEnvelope: { attack: 0.002, decay: 0.2, sustain: 0, release: 0.2 } } },
  { id: "bass", label: "Synth Bass", voice: "Synth", gain: -9.5, filter: 700, options: {
    oscillator: { type: "sawtooth" }, envelope: { attack: 0.005, decay: 0.25, sustain: 0.5, release: 0.15 } } },
];

export const DEFAULT_VOICE = "piano";

export const voiceById = (id) => VOICES.find((v) => v.id === id) || VOICES.find((v) => v.id === DEFAULT_VOICE);

/** The voice `dir` steps (+1 / -1) after `id`, wrapping around like the voice dial on a keyboard. */
export function stepVoice(id, dir) {
  const i = VOICES.findIndex((v) => v.id === id);
  return VOICES[(Math.max(i, 0) + dir + VOICES.length) % VOICES.length].id;
}
