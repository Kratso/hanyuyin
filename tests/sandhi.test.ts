import { describe, expect, it } from 'vitest';
import { analyze, toneMark } from '../src/text/analyze';

const read = (t: string) => analyze(t).syllables.map((s) => toneMark(s.letters, s.tone)).join(' ');
const acc = (t: string, i: number) => analyze(t).syllables[i].accept.map((a) => `${a.r}:${a.level}`).sort();

describe('third-tone sandhi', () => {
  it('changes the first of two 3rd tones within a word', () => {
    expect(read('你好')).toBe('ní hǎo');
  });
  it('handles chains across words', () => {
    expect(read('我很好')).toBe('wó hén hǎo');
    // 我 sits across a word boundary: 2nd tone or low half-3rd are both natural.
    expect(acc('我很好', 0)).toEqual(['T2:ok', 'T3half:ok']);
  });
  it('accepts full or half 3rd at the end of a phrase', () => {
    expect(acc('你好', 1)).toEqual(['T3full:ok', 'T3half:ok']);
  });
  it('expects half-3rd before a non-3rd tone, full dip is only a warning', () => {
    expect(acc('好吃', 0)).toEqual(['T3full:warn', 'T3half:ok']);
  });
  it('does not apply across punctuation', () => {
    expect(read('好，好')).toBe('hǎo hǎo');
  });
  it('applies before an underlying 3rd tone that became light', () => {
    expect(read('哪里')).toBe('ná li');
    expect(read('姐姐')).toBe('jiě jie');
  });
});

describe('一 and 不', () => {
  it('不 before 4th tone', () => {
    expect(read('不对')).toBe('bú duì');
    expect(read('不好')).toBe('bù hǎo');
  });
  it('一 before different tones', () => {
    expect(read('一天')).toBe('yì tiān');
    expect(read('一年')).toBe('yì nián');
    expect(read('一起')).toBe('yì qǐ');
    expect(read('一样')).toBe('yí yàng');
    expect(read('一个')).toBe('yí ge');
  });
  it('一 keeps 1st tone in ordinals, numbers and at the end', () => {
    expect(read('第一')).toBe('dì yī');
    expect(read('十一')).toBe('shí yī');
    expect(read('统一')).toBe('tǒng yī');
    expect(read('一九八四')).toBe('yī jiǔ bā sì');
  });
  it('一 between repeated verbs is light', () => {
    expect(read('看一看')).toBe('kàn yi kàn');
  });
  it('A不A accepts a light 不', () => {
    expect(acc('是不是', 1)).toContain('T5:ok');
  });
});

describe('neutral tones and erhua', () => {
  it('particles and suffixes', () => {
    expect(read('我们的朋友')).toBe('wǒ men de péng you');
    expect(read('桌子')).toBe('zhuō zi');
  });
  it('erhua merges 儿', () => {
    expect(read('一点儿')).toBe('yì diǎnr');
    expect(read('女儿')).toBe('nǚ ér');
  });
});
