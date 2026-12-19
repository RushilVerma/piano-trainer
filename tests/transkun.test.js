// Run: node --test tests
// The JavaScript port of Transkun's front end and decoding (frontend/js/transkun/). Fast checks on small
// hand-made inputs. A full comparison with PyTorch Transkun (137 of 137 notes, same velocities) was run
// once with the real model files and is not repeated here.
import test from "node:test";
import assert from "node:assert/strict";
import { PARAMS, frameCount, prepareConstants, computeFeatures } from "../frontend/js/transkun/features.js";
import { SYMBOLS, viterbiBackward, flattenIntervals, gatherAttributes, offsetFromLogit, mergeSegment, finishNotes, resolveOverlapping, segmentNotes }
  from "../frontend/js/transkun/decode.js";
import { segmentCount } from "../frontend/js/transkun/transcribe.js";

const K = 2;
/** Scores [end][begin][track] for T frames, default very negative, with the given [end, begin, track, value]. */
function scores(T, entries) {
  const S = new Float32Array(T * T * K).fill(-50);
  for (const [e, b, k, v] of entries) S[(e * T + b) * K + k] = v;
  return S;
}

test("the track list is two pedals then MIDI 21..108", () => {
  assert.equal(SYMBOLS.length, 90);
  assert.deepEqual(SYMBOLS.slice(0, 3), [-64, -67, 21]);
  assert.equal(SYMBOLS[89], 108);
});

test("viterbi finds the interval with a positive score and nothing elsewhere", () => {
  const S = scores(6, [[3, 1, 0, 5]]);
  assert.deepEqual(viterbiBackward(S, 6, null, K), [[[1, 3]], []]);
});

test("viterbi picks the better of two overlapping intervals, and keeps single-frame notes", () => {
  const S = scores(8, [[4, 1, 0, 3], [6, 1, 0, 9], [0, 0, 1, 2], [7, 7, 1, 4]]);
  assert.deepEqual(viterbiBackward(S, 8, null, K), [[[1, 6]], [[0, 0], [7, 7]]]);
});

test("a forced start skips what lies before it", () => {
  const S = scores(8, [[2, 0, 0, 5], [6, 4, 0, 5]]);
  assert.deepEqual(viterbiBackward(S, 8, [3, 0], K)[0], [[4, 6]]);
});

test("attribute vectors are [begin, end, begin*end] for each interval", () => {
  const D = 2, T = 3, ctx = new Float32Array(K * T * D).map((_, i) => i + 1);
  const flat = flattenIntervals([[[0, 2]], [[1, 1]]]);
  assert.deepEqual(flat, [[0, 0, 2], [1, 1, 1]]);
  const attr = gatherAttributes(ctx, T, D, flat);
  assert.deepEqual(Array.from(attr.subarray(0, 6)), [1, 2, 5, 6, 5, 12]);
});

test("offsets match torch's ContinuousBernoulli values", () => {
  const cases = [[-6, -0.33921], [-1, -0.082805], [0, 0], [0.02, 0.001657], [1.5, 0.121768], [6, 0.339211]];
  for (const [logit, want] of cases) assert.ok(Math.abs(offsetFromLogit(logit) - want) < 1e-4, `${logit}`);
});

test("a note that continues into the next segment is merged, not doubled", () => {
  const by = new Map();
  mergeSegment(by, [{ start: 1, end: 9, pitch: 60, velocity: 50, hasOnset: true, hasOffset: false }]);
  mergeSegment(by, [{ start: 8, end: 12, pitch: 60, velocity: 40, hasOnset: false, hasOffset: true }]);
  assert.deepEqual(finishNotes(by).map((n) => [n.pitch, n.start, n.end]), [[60, 1, 12]]);
});

test("a note still open at the very end gets an end; one that never started is dropped", () => {
  const by = new Map();
  mergeSegment(by, [{ start: 5, end: 7, pitch: 61, velocity: 50, hasOnset: true, hasOffset: false },
    { start: 0, end: 2, pitch: 62, velocity: 50, hasOnset: false, hasOffset: true }]);
  assert.deepEqual(finishNotes(by).map((n) => n.pitch), [61]);
});

test("overlapping notes of one pitch are cut where the next begins, empty ones removed", () => {
  const out = resolveOverlapping([
    { start: 0, end: 5, pitch: 60 }, { start: 3, end: 8, pitch: 60 }, { start: 4, end: 4, pitch: 62 }]);
  assert.deepEqual(out.map((n) => [n.pitch, n.start, n.end]), [[60, 0, 3], [60, 3, 8]]);
});

test("segment notes carry velocity, refined times and where the next segment starts", () => {
  const vel = new Float32Array(128); vel[77] = 3;
  const of = new Float32Array([0, 0, 1, 1]); // zero offsets, both edges present
  const { notes, lastP } = segmentNotes([[2, 10, 20]], vel, of, 689);
  const frame = PARAMS.hopSize / PARAMS.fs;
  assert.equal(notes[0].pitch, 21);
  assert.equal(notes[0].velocity, 77);
  assert.ok(Math.abs(notes[0].start - 10 * frame) < 1e-9 && Math.abs(notes[0].end - 20 * frame) < 1e-9);
  assert.equal(lastP[2], 20);
});

test("features of a pure tone peak at its mel bin, loud above 1 and never negative", () => {
  const { nFreq, nMels, nWin, windowSize } = PARAMS;
  const fb = new Float32Array(nFreq * nMels);
  for (let m = 0; m < nMels; m++) fb[(m + 1) * nMels + m] = 1; // mel m listens to FFT bin m+1 only
  const windows = new Float32Array(nWin * windowSize).fill(1);
  const consts = prepareConstants(fb, windows);
  const seg = new Float32Array(windowSize * 4);
  const bin = 40; // a tone exactly on FFT bin 40 -> mel 39
  for (let i = 0; i < seg.length; i++) seg[i] = Math.sin((2 * Math.PI * bin * i) / windowSize);
  const f = computeFeatures(seg, consts);
  assert.equal(f.length, frameCount(seg.length) * nMels * nWin);
  const t = 4, base = t * nMels * nWin;
  let best = 0;
  for (let m = 0; m < nMels; m++) if (f[base + m * nWin] > f[base + best * nWin]) best = m;
  assert.equal(best, 39);
  assert.ok(f[base + best * nWin] > 1, "a full-scale tone is loud");
  for (const v of f) assert.ok(v >= -1e-6);
});

test("the number of model runs matches the 16 s / 8 s segmenting", () => {
  assert.equal(segmentCount(30 * 44100), 6); // the 30 s test clip: 6 segments, as in PyTorch
});
