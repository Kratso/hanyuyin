// Synthetic Mandarin-like syllables with known pitch contours, for tests.
import type { Realization } from '../src/text/types';

const SR = 16000;
export const SHAPES: Record<Realization, number[]> = {
  T1: [5, 5, 5, 5, 5], T2: [3, 3, 3.6, 4.4, 5], T3full: [2.2, 1.4, 1, 2, 4],
  T3half: [2, 1.5, 1.2, 1, 1], T4: [5, 4.4, 3.4, 2.2, 1], T5: [3, 3, 2.8, 2.6, 2.5],
};

/** Chao level -> Hz for a synthetic speaker (level 1 = 100 Hz, level 5 = 210 Hz). */
export const hz = (lv: number) => 100 * 2 ** (((lv - 1) / 4) * Math.log2(2.1));

function interp(shape: number[], t: number) {
  const x = t * (shape.length - 1);
  const i = Math.min(shape.length - 2, Math.floor(x));
  return shape[i] + (x - i) * (shape[i + 1] - shape[i]);
}

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

/** Crude vowel: harmonic series with a vowel-like spectral envelope; optional creaky tail. */
export function syllable(shape: number[], dur: number, creakTail = 0): number[] {
  const out: number[] = [];
  // 40 ms fricative onset.
  for (let i = 0; i < 0.04 * SR; i++) out.push((rnd() - 0.5) * 0.05);
  const n = Math.floor(dur * SR);
  let phase = 0;
  const creakStart = n * (1 - creakTail);
  let nextPulse = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = Math.min(1, i / 400, (n - i) / 400);
    if (i >= creakStart) {
      // Creak: sparse irregular glottal pulses (~35-60 Hz), decaying ring.
      if (i >= nextPulse) nextPulse = i + Math.floor(SR / (35 + rnd() * 25));
      const since = i - (nextPulse - Math.floor(SR / 45));
      out.push(0.4 * env * Math.exp(-Math.abs(since) / 40) * Math.sin(2 * Math.PI * 700 * i / SR) + (rnd() - 0.5) * 0.02);
      continue;
    }
    const f = hz(interp(shape, t));
    phase += (2 * Math.PI * f) / SR;
    let s = 0;
    for (let k = 1; k <= 20; k++) {
      const fk = f * k;
      const formant = Math.exp(-(((fk - 750) / 300) ** 2)) + 0.6 * Math.exp(-(((fk - 1200) / 300) ** 2)) + 0.15;
      s += (formant / k) * Math.sin(k * phase);
    }
    out.push(0.3 * env * s);
  }
  // 60 ms near-silence.
  for (let i = 0; i < 0.06 * SR; i++) out.push((rnd() - 0.5) * 0.002);
  return out;
}

