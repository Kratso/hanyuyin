// Forced alignment and goodness-of-pronunciation over frame-level phone posteriors
// from the charsiu Mandarin frame classifier (10 ms frames).
import type { Syllable, Tone } from '../text/types';
import { INITIALS, sylPhones } from './phones';

export interface Posteriors {
  frames: number;
  vocab: number;
  /** Log-softmax values, frames x vocab. */
  logp: Float32Array;
}

export type Vocab = Record<string, number>;

export interface PhoneScore {
  expected: string;
  /** Mean log-posterior margin vs the best competitor (0 = best, negative = worse). */
  gop: number;
  /** The competitor heard most often, if not the expected phone. */
  heard: string | null;
  start: number;
  end: number;
}

export interface SylAlignment {
  start: number;
  end: number;
  /** Rhyme (final) frames, used for tone analysis. */
  finalStart: number;
  finalEnd: number;
  initial: PhoneScore | null;
  final: PhoneScore;
  /** Model tone posterior over tones 1..5 within the final. */
  tone: number[];
}

function lse(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

export function logSoftmax(logits: ArrayLike<number>, frames: number, vocab: number): Float32Array {
  const out = new Float32Array(frames * vocab);
  for (let f = 0; f < frames; f++) {
    const b = f * vocab;
    let m = -Infinity;
    for (let c = 0; c < vocab; c++) m = Math.max(m, logits[b + c]);
    let s = 0;
    for (let c = 0; c < vocab; c++) s += Math.exp(logits[b + c] - m);
    const l = m + Math.log(s);
    for (let c = 0; c < vocab; c++) out[b + c] = logits[b + c] - l;
  }
  return out;
}

/** A unit is a set of vocab ids whose probabilities are summed (e.g. a final in any tone). */
interface Unit { kind: 'sil' | 'initial' | 'final' | 'tail'; ids: number[]; label: string; syl: number; optional: boolean }

export class Aligner {
  private finals: Map<string, number[]> = new Map();
  private initials: Map<string, number> = new Map();
  private silIds: number[];
  private id2label: string[] = [];

  constructor(private vocab: Vocab) {
    for (const [p, i] of Object.entries(vocab)) {
      this.id2label[i] = p;
      const m = /^([a-z]+)([1-5])$/.exec(p);
      if (m) {
        const arr = this.finals.get(m[1]) ?? [0, 0, 0, 0, 0];
        arr[Number(m[2]) - 1] = i;
        this.finals.set(m[1], arr);
      } else if (INITIALS.includes(p)) this.initials.set(p, i);
    }
    this.silIds = ['[SIL]', '[PAD]'].map((p) => vocab[p]).filter((x) => x !== undefined);
  }

  private finalIds(final: string): number[] {
    return this.finals.get(final) ?? this.finals.get('e')!;
  }

  private emit(post: Posteriors, f: number, ids: number[]): number {
    let s = -Infinity;
    const b = f * post.vocab;
    for (const id of ids) s = lse(s, post.logp[b + id]);
    return s;
  }

  align(post: Posteriors, syls: Syllable[]): SylAlignment[] | null {
    const units: Unit[] = [];
    const sil = (syl: number): Unit => ({ kind: 'sil', ids: this.silIds, label: 'sil', syl, optional: true });
    units.push(sil(-1));
    syls.forEach((s, i) => {
      const ph = sylPhones(s.letters, s.erhua);
      if (ph.initial && this.initials.has(ph.initial)) {
        units.push({ kind: 'initial', ids: [this.initials.get(ph.initial)!], label: ph.initial, syl: i, optional: false });
      }
      units.push({ kind: 'final', ids: this.finalIds(ph.final), label: ph.final, syl: i, optional: false });
      for (const t of ph.tail) {
        const id = this.vocab[t];
        if (id !== undefined) units.push({ kind: 'tail', ids: [id], label: t, syl: i, optional: true });
      }
      units.push(sil(i));
    });

    const T = post.frames, S = units.length;
    if (T < syls.length * 2) return null;
    // Viterbi: state s can be entered from s (stay), s-1 (advance) or s-2 when s-1 is optional.
    const NEG = -1e30;
    const score = new Float64Array(S).fill(NEG);
    const back = new Int32Array(T * S);
    const em = (f: number, s: number) => this.emit(post, f, units[s].ids);
    score[0] = em(0, 0);
    if (units[0].optional) score[1] = em(0, 1);
    const next = new Float64Array(S);
    for (let f = 1; f < T; f++) {
      for (let s = 0; s < S; s++) {
        let best = score[s], from = s;
        if (s >= 1 && score[s - 1] > best) { best = score[s - 1]; from = s - 1; }
        if (s >= 2 && units[s - 1].optional && score[s - 2] > best) { best = score[s - 2]; from = s - 2; }
        next[s] = best <= NEG ? NEG : best + em(f, s);
        back[f * S + s] = from;
      }
      score.set(next);
    }
    let s = score[S - 1] >= score[S - 2] ? S - 1 : S - 2;
    const path = new Int32Array(T);
    for (let f = T - 1; f >= 0; f--) {
      path[f] = s;
      if (f > 0) s = back[f * S + s];
    }

    // Collect frame spans per unit.
    const spans = new Map<number, [number, number]>();
    for (let f = 0; f < T; f++) {
      const u = path[f];
      const sp = spans.get(u);
      if (sp) sp[1] = f + 1;
      else spans.set(u, [f, f + 1]);
    }

    const out: SylAlignment[] = [];
    for (let i = 0; i < syls.length; i++) {
      const mine = units.map((u, k) => ({ u, k })).filter((x) => x.u.syl === i && x.u.kind !== 'sil');
      const ini = mine.find((x) => x.u.kind === 'initial');
      const fin = mine.find((x) => x.u.kind === 'final')!;
      const finSpan = spans.get(fin.k) ?? [0, 0];
      const iniSpan = ini ? spans.get(ini.k) ?? [finSpan[0], finSpan[0]] : null;
      const lastSpan = mine.map((x) => spans.get(x.k)).filter(Boolean).at(-1) ?? finSpan;
      out.push({
        start: iniSpan ? iniSpan[0] : finSpan[0],
        end: lastSpan![1],
        finalStart: finSpan[0],
        finalEnd: finSpan[1],
        initial: ini && iniSpan ? this.gop(post, ini.u, iniSpan, 'initial') : null,
        final: this.gop(post, fin.u, finSpan, 'final'),
        tone: this.toneDist(post, fin.u.ids, finSpan),
      });
    }
    return out;
  }

  private gop(post: Posteriors, u: Unit, [a, b]: [number, number], kind: 'initial' | 'final'): PhoneScore {
    const comps: { label: string; ids: number[] }[] = kind === 'initial'
      ? [...this.initials].map(([label, id]) => ({ label, ids: [id] }))
      : [...this.finals].map(([label, ids]) => ({ label, ids }));
    let total = 0;
    const votes = new Map<string, number>();
    for (let f = a; f < b; f++) {
      const mine = this.emit(post, f, u.ids);
      let bestL = -Infinity, bestLabel = u.label;
      for (const c of comps) {
        const v = this.emit(post, f, c.ids);
        if (v > bestL) { bestL = v; bestLabel = c.label; }
      }
      total += Math.min(0, mine - bestL);
      votes.set(bestLabel, (votes.get(bestLabel) ?? 0) + 1);
    }
    const n = Math.max(1, b - a);
    let heard: string | null = null, hv = 0;
    for (const [l, v] of votes) if (v > hv) { hv = v; heard = l; }
    return { expected: u.label, gop: b > a ? total / n : -5, heard: heard === u.label ? null : heard, start: a, end: b };
  }

  private toneDist(post: Posteriors, ids: number[], [a, b]: [number, number]): number[] {
    const acc = [0, 0, 0, 0, 0];
    for (let f = a; f < b; f++) {
      const ps = ids.map((id) => Math.exp(post.logp[f * post.vocab + id]));
      const s = ps.reduce((x, y) => x + y, 0) || 1;
      ps.forEach((p, k) => (acc[k] += p / s));
    }
    const n = Math.max(1, b - a);
    return acc.map((x) => x / n);
  }
}

export type { Tone };
