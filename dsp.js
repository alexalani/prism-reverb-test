// Prism Reverb DSP: a line-for-line port of steps 4 (as_data) and 6 of prism_reverb.ipynb.
// Same constants, same order of operations, same random numbers, so a preset sounds the same here as in the notebook.

export const TWO_PI = 2 * Math.PI;
export const NFFT = 4096, HOP = 1024;
export const R_MIN = 0.01, R_MAX = 0.99;
export const RT_MIN = 0.05, RT_MAX_X = 4.0;
export const DAMP_HZ = 4000.0, IR_MAX_S = 12.0, FADE_MS = 5.0, CEIL = 0.999;

// ---------- FFT (radix-2, in place, complex) ----------
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? TWO_PI : -TWO_PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

// ---------- step 4: one angle of the shader's tables, in entanglement-core's format ----------
export function asData(lutR, lutT, angleDeg) {
  const h = lutR.length, w = lutR[0].length;
  const y = angleDeg / 90 * (h - 1), y0 = Math.floor(y), y1 = Math.min(h - 1, y0 + 1), fy = y - y0;
  const out = { phase: { unit: "rad", values: Array.from({ length: w }, (_, k) => TWO_PI * (k + 0.5) / w) }, angle_deg: angleDeg };
  for (const [X, lut] of [["R", lutR], ["T", lutT]]) {
    const row = lut[y0].map((v, k) => v * (1 - fy) + lut[y1][k] * fy);
    const mean = row.reduce((s, v) => s + v, 0) / w;
    out[X] = { total: row, quantum: row.map(v => v - mean) };
  }
  return out;
}

// ---------- step 6 ----------
export function mulberry32(seed, n) {
  const out = new Float64Array(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return out;
}

export function split(data, which) {
  const total = data[which].total, quantum = data[which].quantum;
  let s = 0;
  for (let i = 0; i < total.length; i++) s += total[i] - quantum[i];
  return { classical: s / total.length, quantum };
}

export function makeCurve(data, which, amount) {
  const { classical, quantum } = split(data, which);
  return { classical, curve: Float64Array.from(quantum, q => classical + amount * q) };
}

export function curveAt(curve, phi) {
  const n = curve.length;
  const pos = ((phi % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI * n;
  const k = Math.floor(pos) % n, f = pos - Math.floor(pos);
  return curve[k] * (1 - f) + curve[(k + 1) % n] * f;
}

export const phaseOf = (f, gapMs, offset = 0) => TWO_PI * f * gapMs / 1000 + offset;
const clip = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function decayTimes(freqs, curve, classical, o, offset = 0) {
  const r0 = clip(classical, R_MIN, R_MAX);
  return Float64Array.from(freqs, f => {
    const r = clip(curveAt(curve, phaseOf(f, o.gap_ms, offset)), R_MIN, R_MAX);
    const rt = o.decay_s * Math.log(r0) / Math.log(r) / (1 + o.damping * f / DAMP_HZ);
    return clip(rt, RT_MIN, RT_MAX_X * o.decay_s);
  });
}

export function buildIR(sr, curve, classical, o, seed) {
  const nb = NFFT / 2 + 1;
  const freqs = Float64Array.from({ length: nb }, (_, k) => k * sr / NFFT);
  const rts = [0, o.width * Math.PI].map(off => decayTimes(freqs, curve, classical, o, off));
  let longest = 0;
  for (const rt of rts) for (const v of rt) longest = Math.max(longest, v);
  const length = Math.min(IR_MAX_S, 1.1 * longest);
  const frames = Math.ceil(length * sr / HOP) + 1;
  const win = Float64Array.from({ length: NFFT }, (_, i) => 0.5 - 0.5 * Math.cos(TWO_PI * i / NFFT));
  const nTail = Math.min(Math.floor(length * sr), (frames - 1) * HOP + NFFT - NFFT / 2);
  const tails = [];
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  for (let ch = 0; ch < 2; ch++) {
    const rt = rts[ch], rand = mulberry32(seed + ch, frames * nb);
    const acc = new Float64Array((frames - 1) * HOP + NFFT);
    for (let m = 0; m < frames; m++) {
      const t = m * HOP / sr;
      re.fill(0); im.fill(0);
      for (let k = 1; k < nb; k++) {                     // k = 0 is DC: left at 0
        const amp = Math.pow(10, -3 * t / rt[k]), ph = TWO_PI * rand[m * nb + k];
        re[k] = amp * Math.cos(ph); im[k] = amp * Math.sin(ph);
      }
      im[NFFT / 2] = 0;                                  // irfft uses only the real part at Nyquist
      for (let k = 1; k < NFFT / 2; k++) { re[NFFT - k] = re[k]; im[NFFT - k] = -im[k]; }
      fft(re, im, true);
      for (let i = 0; i < NFFT; i++) acc[m * HOP + i] += re[i] / NFFT * win[i];
    }
    tails.push(acc.slice(NFFT / 2, NFFT / 2 + nTail));
  }
  const fade = Math.min(nTail, Math.floor(FADE_MS / 1000 * sr));
  let energy = 0;
  for (const tail of tails) {
    for (let i = 0; i < fade; i++) tail[i] *= i / fade;
    for (const v of tail) energy += v * v;
  }
  const norm = Math.sqrt(energy / 2), pre = Math.floor(o.predelay_ms / 1000 * sr);
  const ir = tails.map(tail => {
    const out = new Float64Array(pre + nTail);
    for (let i = 0; i < nTail; i++) out[pre + i] = tail[i] / norm;
    return out;
  });
  return { ir, freqs, rts };
}

// Linear convolution of a with each of bs, by FFT.
function convolve(a, bs) {
  const n = a.length + bs[0].length - 1;
  let size = 1;
  while (size < n) size <<= 1;
  const ar = new Float64Array(size), ai = new Float64Array(size);
  ar.set(a); fft(ar, ai, false);
  return bs.map(b => {
    const br = new Float64Array(size), bi = new Float64Array(size);
    br.set(b); fft(br, bi, false);
    for (let i = 0; i < size; i++) {
      const r = ar[i] * br[i] - ai[i] * bi[i]; bi[i] = ar[i] * bi[i] + ai[i] * br[i]; br[i] = r;
    }
    fft(br, bi, true);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = br[i] / size;
    return out;
  });
}

// chans: one or two Float32/64 arrays. Returns two output channels and the trim in dB.
export function render(chans, ir, o) {
  const len = chans[0].length;
  const mono = Float64Array.from({ length: len }, (_, i) => chans.reduce((s, c) => s + c[i], 0) / chans.length);
  const wet = convolve(mono, ir);
  const dry = chans.length === 2 ? chans : [chans[0], chans[0]];
  let peak = 0;
  const out = wet.map((w, c) => {
    const y = new Float64Array(w.length);
    for (let i = 0; i < w.length; i++) {
      y[i] = (1 - o.mix) * (i < len ? dry[c][i] : 0) + o.mix * w[i];
      peak = Math.max(peak, Math.abs(y[i]));
    }
    return y;
  });
  const trim = peak > CEIL ? CEIL / peak : 1;
  if (trim < 1) for (const y of out) for (let i = 0; i < y.length; i++) y[i] *= trim;
  return { out, trimDb: 20 * Math.log10(trim) };
}

// 16-bit stereo WAV, for the players and downloads.
export function wav(channels, sr) {
  const n = channels[0].length, nc = channels.length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * nc * 2, true); str(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * nc * 2, true);
  for (let i = 0, p = 44; i < n; i++) for (let c = 0; c < nc; c++, p += 2)
    v.setInt16(p, Math.round(clip(channels[c][i], -1, 1) * 32767), true);
  return new Blob([buf], { type: "audio/wav" });
}
