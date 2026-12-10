import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Aligner, logSoftmax } from '../src/asr/align';
import { sylPhones } from '../src/asr/phones';
import { analyze } from '../src/text/analyze';

const vocab: Record<string, number> = JSON.parse(readFileSync('public/models/vocab_zh.json', 'utf8'));
const V = Object.keys(vocab).length;

/** Fake frame posteriors: each listed phone dominates for `n` frames. */
function fake(seq: [string, number][]) {
  const frames = seq.reduce((a, [, n]) => a + n, 0);
  const logits = new Float32Array(frames * V);
  let f = 0;
  for (const [p, n] of seq) {
    for (let k = 0; k < n; k++, f++) logits[f * V + vocab[p]] = 8;
  }
  return { frames, vocab: V, logp: logSoftmax(logits, frames, V) };
}

describe('phones', () => {
  it('maps pinyin to model phones', () => {
    expect(sylPhones('shi', false)).toEqual({ initial: 'sh', final: 'iii', tail: [] });
    expect(sylPhones('yu', false)).toEqual({ initial: null, final: 'v', tail: [] });
    expect(sylPhones('xue', false)).toEqual({ initial: 'x', final: 've', tail: [] });
    expect(sylPhones('liu', false)).toEqual({ initial: 'l', final: 'iou', tail: [] });
    expect(sylPhones('dianr', true)).toEqual({ initial: 'd', final: 'ian', tail: ['rr'] });
    expect(sylPhones('zi', false)).toEqual({ initial: 'z', final: 'ii', tail: [] });
  });
  it('every syllable of a long text maps to known phones', () => {
    const text = '我们的朋友都喜欢吃妈妈做的饺子。小狗跑到河边，看了看水里的影子，以为那是另一只狗。熊猫在竹林里慢慢地走着，女儿说一点儿也不怕。';
    for (const s of analyze(text).syllables) {
      const p = sylPhones(s.letters, s.erhua);
      if (p.initial) expect(vocab[p.initial], s.letters).toBeDefined();
      expect(vocab[p.final + '1'], `${s.char} ${s.letters} -> ${p.final}`).toBeDefined();
    }
  });
});

describe('forced alignment', () => {
  const syls = analyze('你好').syllables;
  it('aligns and scores a correct reading', () => {
    const post = fake([['[SIL]', 10], ['n', 6], ['i2', 15], ['h', 6], ['ao3', 20], ['[SIL]', 10]]);
    const al = new Aligner(vocab).align(post, syls)!;
    expect(al[0].start).toBe(10);
    expect(al[0].finalStart).toBe(16);
    expect(al[1].finalEnd).toBe(57);
    expect(al[0].initial!.gop).toBeGreaterThan(-0.5);
    expect(al[1].final.gop).toBeGreaterThan(-0.5);
    expect(al[0].tone[1]).toBeGreaterThan(0.9); // tone 2 on 你
  });
  it('detects a substituted initial', () => {
    const post = fake([['[SIL]', 10], ['l', 6], ['i2', 15], ['h', 6], ['ao3', 20], ['[SIL]', 10]]);
    const al = new Aligner(vocab).align(post, syls)!;
    expect(al[0].initial!.gop).toBeLessThan(-3);
    expect(al[0].initial!.heard).toBe('l');
  });
});
