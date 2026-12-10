import type { PitchTrack } from '../audio/pitch';
import { speakerRange } from '../audio/pitch';
import { segmentSyllables, voicedPart, type Span } from '../audio/segment';
import type { PhoneScore, SylAlignment } from '../asr/align';
import { prettyPhone } from '../asr/phones';
import { REALIZATION_LABEL } from '../text/analyze';
import type { Realization, Syllable } from '../text/types';
import { classifyTone, type ToneResult } from './tone';

export type Verdict = 'good' | 'warn' | 'unsure' | 'bad';

export interface SoundCheck {
  phone: string;
  verdict: Verdict;
  heard: string | null;
  gop: number;
}

export interface SylResult {
  syl: Syllable;
  span: Span;
  rhyme: Span;
  tone: ToneResult;
  toneVerdict: Verdict;
  toneMsg: string;
  initial: SoundCheck | null;
  final: SoundCheck | null;
  score: number;
}

export interface Evaluation {
  results: SylResult[];
  toneScore: number;
  soundScore: number | null;
  usedModel: boolean;
}

const SHORT: Record<Realization, string> = {
  T1: '1st (high level)', T2: '2nd (rising)', T3full: 'full 3rd (dipping)',
  T3half: 'low half-3rd', T4: '4th (falling)', T5: 'neutral (light)',
};

function soundCheck(p: PhoneScore | null): SoundCheck | null {
  if (!p) return null;
  const verdict: Verdict = p.gop > -1.2 ? 'good' : p.gop > -2.5 ? 'warn' : 'bad';
  return { phone: prettyPhone(p.expected), verdict, heard: p.heard && verdict !== 'good' ? prettyPhone(p.heard) : null, gop: p.gop };
}

export function evaluate(syls: Syllable[], track: PitchTrack, alignment: SylAlignment[] | null): Evaluation | string {
  const range = speakerRange(track.f0);
  if (!range) return 'No voice detected. Check your microphone and try again.';

  let spans: Span[];
  let rhymes: Span[];
  if (alignment) {
    // Model frames and pitch frames are both 10 ms; pitch frames lag ~1 frame (25 ms window centre).
    const shift = (f: number) => Math.max(0, Math.min(track.f0.length, f - 1));
    spans = alignment.map((a) => ({ start: shift(a.start), end: shift(a.end) }));
    rhymes = alignment.map((a) => ({ start: shift(a.finalStart), end: Math.max(shift(a.finalStart) + 1, shift(a.end)) }));
  } else {
    const seg = segmentSyllables(track, syls.length);
    if (!seg) return 'The recording is too short for this text. Read the whole text and try again.';
    spans = seg;
    rhymes = seg.map((s) => voicedPart(track, s));
  }
  const durs = spans.map((s) => (s.end - s.start) * track.hop);
  const sorted = [...durs].sort((a, b) => a - b);
  const avgDur = sorted[sorted.length >> 1] || 0.2;

  const results: SylResult[] = [];
  let prev: Realization | null = null;
  syls.forEach((syl, i) => {
    if (i > 0 && syls[i - 1].phrase !== syl.phrase) prev = null;
    const tone = classifyTone({
      track, range, start: rhymes[i].start, end: rhymes[i].end,
      dur: durs[i], avgDur, prev, modelTone: alignment?.[i].tone,
    });
    prev = tone.best;
    results.push({
      syl, span: spans[i], rhyme: rhymes[i], tone,
      toneVerdict: 'good', toneMsg: '',
      initial: alignment ? soundCheck(alignment[i].initial) : null,
      final: alignment ? soundCheck(alignment[i].final) : null,
      score: 0,
    });
  });

  // Tone verdicts.
  results.forEach((r, i) => {
    const acc = r.syl.accept;
    const best = r.tone.best;
    const hit = acc.find((a) => a.r === best);
    const next = results[i + 1];
    const sameRun = next && next.syl.phrase === r.syl.phrase;
    const isT3 = (x: Realization) => x === 'T3full' || x === 'T3half';
    if (hit && isT3(best) && sameRun && isT3(next.tone.best) && r.syl.baseTone === 3) {
      r.toneVerdict = 'bad';
      r.toneMsg = `Two 3rd tones in a row: this one should change to 2nd tone (3-3 sandhi).`;
      return;
    }
    if (hit) {
      r.toneVerdict = hit.level === 'ok' ? 'good' : 'warn';
      r.toneMsg = hit.level === 'ok'
        ? `Heard ${SHORT[best]}.`
        : warnMessage(best, r.syl);
      return;
    }
    const pAcc = Math.max(...acc.map((a) => r.tone.probs[a.r]));
    const bestAcc = acc.reduce((x, y) => (r.tone.probs[y.r] > r.tone.probs[x.r] ? y : x));
    if (pAcc >= 0.6 * r.tone.probs[best]) {
      r.toneVerdict = 'unsure';
      r.toneMsg = `Probably ${SHORT[bestAcc.r]}, but it was close to ${SHORT[best]}.`;
      return;
    }
    r.toneVerdict = 'bad';
    r.toneMsg = `Heard ${SHORT[best]}; expected ${acc.filter((a) => a.level === 'ok').map((a) => REALIZATION_LABEL[a.r]).join(' or ')}.`;
  });

  const tv: Record<Verdict, number> = { good: 1, warn: 0.75, unsure: 0.6, bad: 0 };
  let soundSum = 0, soundN = 0;
  for (const r of results) {
    const parts = [r.initial, r.final].filter(Boolean) as SoundCheck[];
    const s = parts.length ? parts.reduce((a, p) => a + tv[p.verdict], 0) / parts.length : null;
    if (s !== null) { soundSum += s; soundN++; }
    r.score = s === null ? tv[r.toneVerdict] : 0.6 * tv[r.toneVerdict] + 0.4 * s;
  }
  return {
    results,
    toneScore: results.reduce((a, r) => a + tv[r.toneVerdict], 0) / results.length,
    soundScore: soundN ? soundSum / soundN : null,
    usedModel: !!alignment,
  };
}

function warnMessage(best: Realization, syl: Syllable): string {
  if (best === 'T3full') return 'Full dipping 3rd tone mid-phrase. Natural speech uses the low half-3rd here.';
  if (best === 'T3half' && syl.tone === 2) return 'Low half-3rd here; within a word the 2nd tone (sandhi) is standard.';
  if (syl.tone === 5) return `Heard a full ${SHORT[best]}; standard Mandarin makes this syllable light (neutral).`;
  return `Heard ${SHORT[best]}; acceptable, but not the standard choice here.`;
}
