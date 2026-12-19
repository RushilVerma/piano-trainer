// Transkun's decoding, in plain JavaScript: the semi-CRF Viterbi that turns the model's pairwise scores into
// note intervals, the note attributes, and the stitching of 16 s segments. Ported from transkun 2.0.1
// (CRF/NeuralSemiCRFInterval.py viterbiBackward, ModelTransformer.py transcribeFrames / transcribe,
// Data.py resolveOverlapping). No browser APIs here, so Node can test it.

import { PARAMS } from "./features.js";

/** The 90 tracks: sustain pedal (-64), soft pedal (-67), then MIDI pitches 21..108. */
export const SYMBOLS = Object.freeze([-64, -67, ...Array.from({ length: 88 }, (_, i) => 21 + i)]);
const K = SYMBOLS.length;

/**
 * Best path through the scores of every track, found backwards in time.
 * S: Float32Array laid out [end][begin][track] (T*T*K), T frames. forcedStartPos: where each track's
 * path starts (default 0). Returns, per track, a list of [begin, end] frame intervals.
 * (The "no event" score is 0 for every frame, as the export notes say.)
 */
export function viterbiBackward(S, T, forcedStartPos = null, nTracks = K) {
  const at = (e, b) => (e * T + b) * nTracks;
  const q = new Float32Array(T * nTracks);
  const ptr = new Int16Array((T - 1) * nTracks); // row i-1 holds the choice made at step i
  for (let k = 0; k < nTracks; k++) { const d = S[at(T - 1, T - 1) + k]; q[(T - 1) * nTracks + k] = d > 0 ? d : 0; }

  const bestV = new Float32Array(nTracks), bestSel = new Int16Array(nTracks);
  for (let i = 1; i < T; i++) {
    const j = T - i - 1;
    for (let k = 0; k < nTracks; k++) { bestV[k] = q[(j + 1) * nTracks + k]; bestSel[k] = -1; } // skip frame j
    for (let e = j + 1; e < T; e++) {
      const so = at(e, j), qo = e * nTracks;
      for (let k = 0; k < nTracks; k++) {
        const v = q[qo + k] + S[so + k];
        if (v > bestV[k]) { bestV[k] = v; bestSel[k] = e - (j + 1); }
      }
    }
    const dj = at(j, j);
    for (let k = 0; k < nTracks; k++) {
      ptr[(i - 1) * nTracks + k] = bestSel[k];
      const d = S[dj + k];
      q[j * nTracks + k] = bestV[k] + (d > 0 ? d : 0);
    }
  }

  const result = [];
  for (let k = 0; k < nTracks; k++) {
    const out = [];
    let j = forcedStartPos ? forcedStartPos[k] : 0;
    while (j < T - 1) {
      const sel = ptr[(T - j - 2) * nTracks + k];
      if (S[at(j, j) + k] > 0) out.push([j, j]);
      if (sel < 0) j += 1;
      else { const e = sel + j + 1; out.push([j, e]); j = e; }
    }
    if (S[at(T - 1, T - 1) + k] > 0) out.push([T - 1, T - 1]);
    result.push(out);
  }
  return result;
}

/** All intervals as one list, plus the inputs the attribute heads need: [track, begin, end]. */
export function flattenIntervals(perTrack) {
  const flat = [];
  perTrack.forEach((list, k) => { for (const [b, e] of list) flat.push([k, b, e]); });
  return flat;
}

/** attr vectors [ctx_begin, ctx_end, ctx_begin*ctx_end] for the heads. ctx is [track][T][D]. */
export function gatherAttributes(ctx, T, D, flat) {
  const attr = new Float32Array(flat.length * 3 * D);
  flat.forEach(([k, b, e], n) => {
    const a = (k * T + b) * D, c = (k * T + e) * D, o = n * 3 * D;
    for (let d = 0; d < D; d++) { const x = ctx[a + d], y = ctx[c + d]; attr[o + d] = x; attr[o + D + d] = y; attr[o + 2 * D + d] = x * y; }
  });
  return attr;
}

/** torch.distributions.ContinuousBernoulli(logits).mean, then the model's own rescale to [-0.5, 0.5] frames. */
export function offsetFromLogit(logit) {
  const eps = 1.1920929e-7; // float32 eps, as torch clamps with
  let p = 1 / (1 + Math.exp(-logit));
  p = Math.min(1 - eps, Math.max(eps, p));
  let mean;
  if (p >= 0.499 && p <= 0.501) mean = 0.5 + (p - 0.5) / 3;
  else mean = p / (2 * p - 1) + 1 / (Math.log1p(-p) - Math.log(p));
  return Math.min(0.5, Math.max(-0.5, (mean - 0.5) / 0.99));
}

function argmax(a, from, to) { let best = from; for (let i = from + 1; i < to; i++) if (a[i] > a[best]) best = i; return best - from; }

/**
 * One segment's notes (times relative to the segment) and, per track, where the next segment must start.
 * flat: [track, begin, end][]; vel: Float32Array [N*128]; of: Float32Array [N*4]; nFrame: frames in the segment.
 */
export function segmentNotes(flat, vel, of, lastFrameIdx, nTracks = K) {
  const frameDur = PARAMS.hopSize / PARAMS.fs;
  const notes = [], lastP = new Array(nTracks).fill(0), lastEnd = new Array(nTracks).fill(0);
  flat.forEach(([k, b, e], n) => {
    const velocity = argmax(vel, n * 128, n * 128 + 128);
    const o0 = offsetFromLogit(of[n * 4]), o1 = offsetFromLogit(of[n * 4 + 1]);
    const presOn = of[n * 4 + 2] > 0, presOff = of[n * 4 + 3] > 0;
    let start = (b + o0) * frameDur, end = (e + o1) * frameDur;
    const hasOnset = b > 0 || presOn, hasOffset = e < lastFrameIdx || presOff;
    start = Math.max(start, lastEnd[k]);
    end = Math.max(end, start + 1e-8);
    lastEnd[k] = end;
    notes.push({ start, end, pitch: SYMBOLS[k], velocity, hasOnset, hasOffset });
    if (hasOffset) lastP[k] = e;
  });
  notes.sort((x, y) => x.start - y.start || x.end - y.end || x.pitch - y.pitch);
  return { notes, lastP };
}

/** Merges the notes of one more segment into the running per-pitch lists (transcribe(), mergeIncompleteEvent). */
export function mergeSegment(byPitch, segNotes) {
  for (const e of segNotes) {
    const list = byPitch.get(e.pitch);
    if (list && list.length > 0) {
      const last = list[list.length - 1];
      if (e.start < last.end) {
        if (e.hasOnset) list[list.length - 1] = e;
        else { last.hasOffset = e.hasOffset; last.end = Math.max(e.end, last.end); }
        continue;
      }
    }
    if (e.hasOnset) { if (list) list.push(e); else byPitch.set(e.pitch, [e]); }
  }
}

/** Data.resolveOverlapping: a note ends where the next note of the same pitch begins; empty notes are dropped. */
export function resolveOverlapping(notes) {
  const order = (x, y) => x.start - y.start || x.end - y.end || x.pitch - y.pitch;
  notes.sort(order);
  const lastByPitch = new Map();
  for (const n of notes) {
    const prev = lastByPitch.get(n.pitch);
    if (prev && prev.end > n.start) prev.end = n.start;
    lastByPitch.set(n.pitch, n);
  }
  return notes.filter((n) => n.start < n.end).sort(order);
}

/** After the last segment: open notes end, then only notes with an end are kept. */
export function finishNotes(byPitch) {
  const all = [];
  for (const list of byPitch.values()) {
    if (list.length > 0) list[list.length - 1].hasOffset = true;
    all.push(...list);
  }
  return resolveOverlapping(all.filter((n) => n.hasOffset));
}
