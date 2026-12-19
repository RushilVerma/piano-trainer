// The whole Transkun pipeline for a mono 44.1 kHz recording, with the neural network passed in:
//   runModel(features: Float32Array, T) -> { S, ctx, T }        (transkun.onnx)
//   runHeads(attr: Float32Array, n)     -> { vel, of }          (transkun-heads.onnx)
// so it runs in a worker with onnxruntime-web, or in Node with fakes or onnxruntime-node.

import { PARAMS, computeFeatures } from "./features.js";
import { SYMBOLS, viterbiBackward, flattenIntervals, gatherAttributes, segmentNotes, mergeSegment, finishNotes } from "./decode.js";

const CTX_SIZE = 256;
const HEAD_CHUNK = 2048;

/** Number of model runs for `nSamples` of audio, for progress bars. */
export function segmentCount(nSamples) {
  const { fs, hopSize, segmentSeconds, hopSeconds } = PARAMS;
  const pad = Math.ceil((segmentSeconds - hopSeconds) * fs);
  const step = Math.ceil((hopSeconds * fs) / hopSize) * hopSize;
  return Math.ceil((nSamples + 2 * pad) / step);
}

/**
 * Returns notes [{start, end, pitch, velocity}] in seconds, MIDI pitches only (pedals are dropped).
 * options: consts (prepareConstants), runModel, runHeads, onProgress(done, total), isCancelled().
 */
export async function transcribeAudio(audio, { consts, runModel, runHeads, onProgress = () => {}, isCancelled = () => false }) {
  const { fs, hopSize, segmentSeconds, hopSeconds } = PARAMS;
  const padTime = segmentSeconds - hopSeconds;
  const pad = Math.ceil(padTime * fs);
  const x = new Float32Array(audio.length + 2 * pad);
  x.set(audio, pad);
  const nSample = x.length;
  const stepSize = Math.ceil((hopSeconds * fs) / hopSize) * hopSize;
  const segmentSize = Math.ceil(segmentSeconds * fs);
  const lastFrameIdx = Math.round(segmentSize / hopSize);
  const stepFrames = Math.trunc(stepSize / hopSize);
  let startPos = new Array(SYMBOLS.length).fill(Math.floor((padTime * fs) / hopSize));

  const total = Math.ceil(nSample / stepSize);
  const byPitch = new Map();
  for (let i = 0, done = 0; i < nSample; i += stepSize, done++) {
    if (isCancelled()) throw new Error("cancelled");
    onProgress(done, total);
    const slice = new Float32Array(segmentSize); // zero padded at the end
    slice.set(x.subarray(i, Math.min(i + segmentSize, nSample)));
    const features = computeFeatures(slice, consts);
    const { S, ctx, T } = await runModel(features, features.length / (PARAMS.nMels * PARAMS.nWin));
    const flat = flattenIntervals(viterbiBackward(S, T, startPos));

    let notes = [], lastP = new Array(SYMBOLS.length).fill(0);
    if (flat.length > 0) {
      const attr = gatherAttributes(ctx, T, CTX_SIZE, flat);
      const vel = new Float32Array(flat.length * 128), of = new Float32Array(flat.length * 4);
      for (let a = 0; a < flat.length; a += HEAD_CHUNK) {
        const n = Math.min(HEAD_CHUNK, flat.length - a);
        const out = await runHeads(attr.subarray(a * 3 * CTX_SIZE, (a + n) * 3 * CTX_SIZE), n);
        vel.set(out.vel, a * 128); of.set(out.of, a * 4);
      }
      ({ notes, lastP } = segmentNotes(flat, vel, of, lastFrameIdx));
    }
    startPos = lastP.map((p) => Math.max(p - stepFrames, 0));

    const begin = i / fs - padTime;
    for (const n of notes) { n.start = Math.max(n.start + begin, 0); n.end = Math.max(n.end + begin, n.start); }
    mergeSegment(byPitch, notes);
  }
  onProgress(total, total);
  return finishNotes(byPitch)
    .filter((n) => n.pitch >= 21)
    .map(({ start, end, pitch, velocity }) => ({ start, end, pitch, velocity }));
}
