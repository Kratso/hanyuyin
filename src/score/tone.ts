import type { PitchTrack } from '../audio/pitch';
import type { Realization, Tone } from '../text/types';

export const REALIZATIONS: Realization[] = ['T1', 'T2', 'T3full', 'T3half', 'T4', 'T5'];

/** Chao-scale (1-5) contour templates, 5 points over the syllable rhyme. */
const TEMPLATES: Record<Exclude<Realization, 'T5'>, number[]> = {
  T1: [4.6, 4.6, 4.6, 4.6, 4.6],
  T2: [3.0, 2.9, 3.3, 4.1, 4.9],
  T3full: [2.4, 1.6, 1.2, 2.0, 3.6],
  T3half: [2.1, 1.6, 1.3, 1.1, 1.0],
  T4: [4.9, 4.5, 3.6, 2.5, 1.4],
};

/** Neutral tone pitch depends on the preceding realised tone. */
function neutralTemplate(prev: Realization | null): number[] {
  switch (prev) {
    case 'T1': return [2.8, 2.6, 2.4, 2.2, 2.0];
    case 'T2': return [3.2, 3.0, 2.8, 2.6, 2.4];
    case 'T3full':
    case 'T3half': return [3.4, 3.6, 3.7, 3.7, 3.6];
    case 'T4': return [1.9, 1.7, 1.5, 1.3, 1.2];
    default: return [3, 3, 2.8, 2.6, 2.5];
  }
}

export interface Range { lo: number; mid: number; hi: number }

export interface ToneInput {
  track: PitchTrack;
  range: Range;
  /** Frame range of the syllable's rhyme (final). */
  start: number;
  end: number;
  /** Whole-syllable duration in seconds and the utterance average. */
  dur: number;
  avgDur: number;
  prev: Realization | null;
  /** Optional tone posterior from the acoustic model, index 0..4 = tones 1..5. */
  modelTone?: number[];
}

export interface ToneResult {
  probs: Record<Realization, number>;
  best: Realization;
  /** Pitch contour in Chao levels per frame (NaN when unvoiced) for plotting. */
  levels: number[];
  /** Five-point resampled contour, or null if too little voicing. */
  shape: number[] | null;
  creak: number;
  voiced: number;
}

export function toLevel(hz: number, r: Range): number {
  const st = (h: number) => 12 * Math.log2(h);
  let lo = st(r.lo), hi = st(r.hi);
  const mid = st(r.mid);
  if (hi - lo < 8) { lo = Math.min(lo, mid - 4); hi = Math.max(hi, mid + 4); }
  return 1 + (4 * (st(hz) - lo)) / (hi - lo);
}

function resample(vals: { t: number; v: number }[], n: number): number[] {
  const t0 = vals[0].t, t1 = vals[vals.length - 1].t;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = t0 + ((t1 - t0) * k) / (n - 1);
    let j = 0;
    while (j < vals.length - 2 && vals[j + 1].t < t) j++;
    const a = vals[j], b = vals[j + 1] ?? a;
    const w = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
    out.push(a.v + w * (b.v - a.v));
  }
  return out;
}

function dist(obs: number[], tmpl: number[]): number {
  let off = 0;
  for (let i = 0; i < obs.length; i++) off += obs[i] - tmpl[i];
  off /= obs.length;
  const o = Math.max(-1.3, Math.min(1.3, off));
  let se = 0;
  for (let i = 0; i < obs.length; i++) se += (obs[i] - tmpl[i] - o) ** 2;
  return Math.sqrt(se / obs.length) + 0.55 * Math.abs(o) + 0.8 * Math.max(0, Math.abs(off) - 1.3);
}

export function classifyTone(inp: ToneInput): ToneResult {
  const { track, range, start, end } = inp;
  const levels: number[] = [];
  const voicedPts: { t: number; v: number }[] = [];
  let speech = 0, creaky = 0;
  for (let f = start; f < end; f++) {
    const hz = track.f0[f];
    const loud = track.db[f] > -35;
    if (loud) speech++;
    if (hz > 0) {
      const lv = toLevel(hz, range);
      levels.push(lv);
      voicedPts.push({ t: f, v: lv });
      if (lv < 0.6) creaky++;
    } else {
      levels.push(NaN);
      if (loud) creaky++;
    }
  }
  const creak = speech > 0 ? creaky / speech : 0;
  const voiced = end > start ? voicedPts.length / (end - start) : 0;

  // Drop the first 15% of voiced frames (consonant onset perturbation).
  const trimmed = voicedPts.slice(Math.floor(voicedPts.length * 0.15));
  const shape = trimmed.length >= 4 ? resample(trimmed, 5).map((v) => Math.max(0, Math.min(6, v))) : null;

  const d: Record<Realization, number> = { T1: 3, T2: 3, T3full: 3, T3half: 3, T4: 3, T5: 3 };
  if (shape) {
    for (const r of Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]) d[r] = dist(shape, TEMPLATES[r]);
    d.T5 = dist(shape, neutralTemplate(inp.prev)) + 0.2;
  } else {
    // Little or no periodic voicing: typical of creaky low 3rd tone, or a very short light syllable.
    d.T3half = 1.0;
    d.T5 = 1.1;
  }
  // Creak is strong evidence for a low (half-)3rd tone.
  if (creak > 0.2) {
    d.T3half -= 0.9 * creak;
    d.T3full -= 0.4 * creak;
    d.T1 += 0.6 * creak;
    d.T2 += 0.3 * creak;
  }
  // Duration: light syllables are short; full tones are not.
  const rel = inp.avgDur > 0 ? inp.dur / inp.avgDur : 1;
  d.T5 += Math.max(0, rel - 0.8) * 1.2;
  if (rel < 0.55) for (const r of ['T1', 'T2', 'T3full', 'T4'] as Realization[]) d[r] += (0.55 - rel) * 1.5;
  // A full dip needs time.
  if (rel < 0.8) d.T3full += (0.8 - rel) * 1.2;

  const sigma = 0.55;
  const logp: Record<Realization, number> = {} as Record<Realization, number>;
  for (const r of REALIZATIONS) logp[r] = -(d[r] ** 2) / (2 * sigma * sigma);
  if (inp.modelTone) {
    const toneOf: Record<Realization, Tone> = { T1: 1, T2: 2, T3full: 3, T3half: 3, T4: 4, T5: 5 };
    for (const r of REALIZATIONS) logp[r] += 0.6 * Math.log(inp.modelTone[toneOf[r] - 1] + 0.05);
  }
  const mx = Math.max(...REALIZATIONS.map((r) => logp[r]));
  let sum = 0;
  const probs = {} as Record<Realization, number>;
  for (const r of REALIZATIONS) { probs[r] = Math.exp(logp[r] - mx); sum += probs[r]; }
  for (const r of REALIZATIONS) probs[r] /= sum;
  const best = REALIZATIONS.reduce((a, b) => (probs[b] > probs[a] ? b : a));
  return { probs, best, levels, shape, creak, voiced };
}
