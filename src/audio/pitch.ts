/**
 * Pitch tracking (YIN) and frame energy for 16 kHz mono audio, 10 ms hop.
 * Audio is decimated to 8 kHz internally for speed (F0 range 55-500 Hz).
 */
export interface PitchTrack {
  /** Seconds per frame. */
  hop: number;
  /** F0 in Hz per frame, 0 when unvoiced. */
  f0: Float32Array;
  /** YIN aperiodicity (0 = perfectly periodic, 1 = noise). */
  aper: Float32Array;
  /** Frame energy in dB (relative, max = 0). */
  db: Float32Array;
}

const FMIN = 55;
const FMAX = 500;

function decimate2(x: Float32Array): Float32Array {
  // Simple low-pass (5-tap) then take every 2nd sample.
  const n = Math.floor(x.length / 2);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = 2 * i;
    const a = x[j - 2] ?? 0, b = x[j - 1] ?? 0, c = x[j], d = x[j + 1] ?? 0, e = x[j + 2] ?? 0;
    y[i] = 0.1 * a + 0.2 * b + 0.4 * c + 0.2 * d + 0.1 * e;
  }
  return y;
}

export function trackPitch(audio16k: Float32Array): PitchTrack {
  const sr = 8000;
  const x = decimate2(audio16k);
  const hop = 80; // 10 ms
  const win = 200; // 25 ms (short, so fast falls stay periodic within the window)
  const tauMin = Math.floor(sr / FMAX);
  const tauMax = Math.ceil(sr / FMIN);
  const frames = Math.max(0, Math.floor((x.length - win - tauMax) / hop) + 1);
  const f0 = new Float32Array(frames);
  const aper = new Float32Array(frames).fill(1);
  const db = new Float32Array(frames);
  const d = new Float32Array(tauMax + 1);
  let maxDb = -Infinity;

  for (let f = 0; f < frames; f++) {
    const s = f * hop;
    let e = 0;
    for (let i = 0; i < win; i++) e += x[s + i] * x[s + i];
    const dB = 10 * Math.log10(e / win + 1e-10);
    db[f] = dB;
    if (dB > maxDb) maxDb = dB;
  }
  for (let f = 0; f < frames; f++) db[f] -= maxDb;

  for (let f = 0; f < frames; f++) {
    if (db[f] < -45) continue;
    const s = f * hop;
    // Difference function.
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < win; i++) {
        const diff = x[s + i] - x[s + i + tau];
        sum += diff * diff;
      }
      d[tau] = sum;
    }
    // Cumulative mean normalised difference.
    let run = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      run += d[tau];
      d[tau] = run > 0 ? (d[tau] * tau) / run : 1;
    }
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < 0.25) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      // Fall back to global minimum, marked as weakly periodic.
      let mv = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau] < mv) { mv = d[tau]; best = tau; }
      aper[f] = mv;
      if (mv > 0.45) continue;
    } else {
      aper[f] = d[best];
    }
    // Parabolic interpolation.
    const a = d[best - 1] ?? d[best], b = d[best], c = d[best + 1] ?? d[best];
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    f0[f] = sr / (best + Math.max(-1, Math.min(1, shift)));
  }
  cleanF0(f0);
  return { hop: 0.01, f0, aper, db };
}

/** Remove isolated voiced frames and fix octave jumps against a running median. */
function cleanF0(f0: Float32Array) {
  const n = f0.length;
  // Drop voiced runs shorter than 3 frames.
  for (let i = 0; i < n; ) {
    if (f0[i] === 0) { i++; continue; }
    let j = i;
    while (j < n && f0[j] > 0) j++;
    if (j - i < 3) for (let k = i; k < j; k++) f0[k] = 0;
    i = j;
  }
  // Octave correction against a 9-frame median of voiced neighbours.
  const out = Float32Array.from(f0);
  for (let i = 0; i < n; i++) {
    if (f0[i] === 0) continue;
    const nb: number[] = [];
    for (let k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 4); k++) if (f0[k] > 0) nb.push(f0[k]);
    nb.sort((p, q) => p - q);
    const med = nb[nb.length >> 1];
    const r = f0[i] / med;
    if (r > 1.8 && r < 2.2) out[i] = f0[i] / 2;
    else if (r > 0.45 && r < 0.56) out[i] = f0[i] * 2;
  }
  // 3-frame median smoothing within voiced runs.
  for (let i = 1; i < n - 1; i++) {
    if (out[i - 1] > 0 && out[i] > 0 && out[i + 1] > 0) {
      const t = [out[i - 1], out[i], out[i + 1]].sort((p, q) => p - q);
      f0[i] = t[1];
    } else f0[i] = out[i];
  }
}

export function hzToSemitones(hz: number, ref: number): number {
  return 12 * Math.log2(hz / ref);
}

/** Speaker pitch range from voiced frames: [low, mid, high] in Hz. */
export function speakerRange(f0: Float32Array): { lo: number; mid: number; hi: number } | null {
  const v = Array.from(f0).filter((x) => x > 0).sort((a, b) => a - b);
  if (v.length < 10) return null;
  const q = (p: number) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { lo: q(0.05), mid: q(0.5), hi: q(0.95) };
}
