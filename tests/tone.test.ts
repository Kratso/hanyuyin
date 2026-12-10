import { describe, expect, it } from 'vitest';
import { trackPitch } from '../src/audio/pitch';
import { evaluate } from '../src/score/evaluate';
import { analyze } from '../src/text/analyze';
import type { Realization } from '../src/text/types';
import { hz, SHAPES, syllable } from './synth';

describe('pitch tracking', () => {
  it('tracks a steady tone', () => {
    const a = Float32Array.from(syllable([3, 3, 3, 3, 3], 0.5));
    const tr = trackPitch(a);
    const v = Array.from(tr.f0).filter((x) => x > 0);
    const med = v.sort((p, q) => p - q)[v.length >> 1];
    expect(Math.abs(med - hz(3))).toBeLessThan(4);
  });
});

describe('tone classification (synthetic speech, model-free segmentation)', () => {
  // 他来晚了吗 is not used: we need precise tone targets, so pick a text and synthesise its realisations.
  // 妈麻好骂, 你好 : T1 T2 T3half(creaky) T4, then T2 T3full at the phrase end.
  const text = '妈麻好骂你好';
  const plan: [Realization, number, number][] = [
    ['T1', 0.26, 0], ['T2', 0.28, 0], ['T3half', 0.26, 0.4], ['T4', 0.24, 0], ['T2', 0.26, 0], ['T3full', 0.42, 0],
  ];
  const pcm = Float32Array.from([
    ...new Array(1600).fill(0),
    ...plan.flatMap(([r, d, c]) => syllable(SHAPES[r], d, c)),
  ]);
  const track = trackPitch(pcm);
  const ev = evaluate(analyze(text).syllables, track, null);

  it('evaluates', () => {
    expect(typeof ev).not.toBe('string');
  });
  if (typeof ev === 'string') return;
  plan.forEach(([r], i) => {
    it(`syllable ${i + 1} is heard as ${r}`, () => {
      expect(ev.results[i].tone.best).toBe(r);
    });
  });
  it('accepts the creaky half-3rd and the final full 3rd', () => {
    expect(ev.results[2].toneVerdict).toBe('good');
    expect(ev.results[5].toneVerdict).toBe('good');
    expect(ev.toneScore).toBeGreaterThan(0.9);
  });
});

describe('3-3 sandhi is enforced in audio', () => {
  it('flags 你好 read without sandhi', () => {
    const pcm = Float32Array.from([
      ...new Array(1600).fill(0),
      ...syllable(SHAPES.T3half, 0.26, 0.3), ...syllable(SHAPES.T3full, 0.42),
      ...syllable(SHAPES.T1, 0.26), ...syllable(SHAPES.T4, 0.26),
    ]);
    const ev = evaluate(analyze('你好他去').syllables, trackPitch(pcm), null);
    if (typeof ev === 'string') throw new Error(ev);
    expect(ev.results[0].tone.best).toBe('T3half');
    expect(ev.results[0].toneVerdict).toBe('bad');
    expect(ev.results[0].toneMsg).toMatch(/3-3 sandhi/);
  });
});
