// Transkun's audio front end in plain JavaScript: frames -> gain normalisation -> 6 windows -> FFT ->
// power -> mel filterbank -> log. It reproduces transkun.Util.MelSpectrum / makeFrame (transkun 2.0.1).
// Pure functions on typed arrays: no browser APIs, so Node can test it.

export const PARAMS = Object.freeze({
  fs: 44100, windowSize: 4096, hopSize: 1024, nMels: 229, nWin: 6, eps: 1e-5, nFreq: 2049,
  segmentSeconds: 16, hopSeconds: 8,
});

/** Number of frames for `n` samples: ceil(n / hop) + 1. */
export const frameCount = (n, hop = PARAMS.hopSize) => Math.ceil(n / hop) + 1;

/**
 * Turns the two constant tables into what computeFeatures uses.
 * freq2mels: Float32Array [nFreq * nMels] (row = frequency bin), windows: Float32Array [nWin * windowSize].
 * The mel filters are triangles, so each mel bin only needs the few frequency bins where it is non-zero.
 */
export function prepareConstants(freq2mels, windows) {
  const { nFreq, nMels } = PARAMS;
  const start = new Int32Array(nMels), end = new Int32Array(nMels), weights = [];
  for (let m = 0; m < nMels; m++) {
    let lo = -1, hi = -1;
    for (let f = 0; f < nFreq; f++) {
      if (freq2mels[f * nMels + m] !== 0) { if (lo < 0) lo = f; hi = f; }
    }
    if (lo < 0) { lo = 0; hi = -1; }
    start[m] = lo; end[m] = hi + 1;
    const w = new Float32Array(hi + 1 - lo);
    for (let f = lo; f <= hi; f++) w[f - lo] = freq2mels[f * nMels + m];
    weights.push(w);
  }
  return { windows, melStart: start, melEnd: end, melWeights: weights, fft: makeFft(PARAMS.windowSize) };
}

function makeFft(n) {
  const levels = Math.log2(n);
  if (!Number.isInteger(levels)) throw new Error("FFT size must be a power of two");
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  return { n, cos, sin, rev };
}

/** In-place complex FFT (forward, unnormalised). */
function fftInPlace(re, im, { n, cos, sin, rev }) {
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = i, k = 0; j < i + half; j++, k += step) {
        const l = j + half;
        const tre = re[l] * cos[k] + im[l] * sin[k];
        const tim = -re[l] * sin[k] + im[l] * cos[k];
        re[l] = re[j] - tre; im[l] = im[j] - tim;
        re[j] += tre; im[j] += tim;
      }
    }
  }
}

/**
 * Features for one segment of mono audio (Float32Array, any length): Float32Array [T * nMels * nWin]
 * laid out as [frame][mel][window], the model's input (with a leading batch of 1).
 */
export function computeFeatures(segment, consts) {
  const { windowSize: N, hopSize: hop, nMels, nWin, eps, nFreq } = PARAMS;
  const T = frameCount(segment.length);
  const lPad = N / 2, padded = new Float32Array((T - 1) * hop + N);
  padded.set(segment, lPad); // zero padding on both sides, like F.pad in makeFrame

  // Gain normalisation over every sample of every (overlapping) frame, with the unbiased std, as torch does.
  let sum = 0, sumSq = 0;
  for (let t = 0; t < T; t++) {
    const o = t * hop;
    for (let i = 0; i < N; i++) { const v = padded[o + i]; sum += v; sumSq += v * v; }
  }
  const count = T * N, mean = sum / count;
  const std = Math.sqrt(Math.max(0, (sumSq - count * mean * mean) / (count - 1)));
  const scale = 1 / (std + 1e-8);

  const { windows, melStart, melEnd, melWeights, fft } = consts;
  const out = new Float32Array(T * nMels * nWin);
  const re = new Float64Array(N), im = new Float64Array(N), frame = new Float64Array(N);
  const power = Array.from({ length: nWin }, () => new Float64Array(nFreq));
  const logEps = Math.log(eps), norm = 1 / -logEps, ortho = 1 / N; // |ortho rfft|^2 = |fft|^2 / N

  for (let t = 0; t < T; t++) {
    const o = t * hop;
    for (let i = 0; i < N; i++) frame[i] = (padded[o + i] - mean) * scale;
    // two real windowed signals per complex FFT: a in the real part, b in the imaginary part
    for (let w = 0; w < nWin; w += 2) {
      const wa = windows.subarray(w * N, (w + 1) * N), wb = windows.subarray((w + 1) * N, (w + 2) * N);
      for (let i = 0; i < N; i++) { re[i] = frame[i] * wa[i]; im[i] = frame[i] * wb[i]; }
      fftInPlace(re, im, fft);
      const pa = power[w], pb = power[w + 1];
      for (let k = 0; k < nFreq; k++) {
        const k2 = (N - k) & (N - 1);
        const ar = 0.5 * (re[k] + re[k2]), ai = 0.5 * (im[k] - im[k2]);
        const br = 0.5 * (im[k] + im[k2]), bi = -0.5 * (re[k] - re[k2]);
        pa[k] = (ar * ar + ai * ai) * ortho;
        pb[k] = (br * br + bi * bi) * ortho;
      }
    }
    const base = t * nMels * nWin;
    for (let m = 0; m < nMels; m++) {
      const lo = melStart[m], hi = melEnd[m], wts = melWeights[m];
      for (let w = 0; w < nWin; w++) {
        const p = power[w];
        let acc = 0;
        for (let f = lo; f < hi; f++) acc += p[f] * wts[f - lo];
        out[base + m * nWin + w] = (Math.log(acc + eps) - logEps) * norm;
      }
    }
  }
  return out;
}
