import { pinyin } from 'pinyin-pro';
import { NEUTRAL_WORDS, NOT_NEUTRAL_WORDS } from './neutralWords';
import type { Accepted, Analysis, Realization, Syllable, Token, Tone } from './types';

const HAN = /\p{Script=Han}/u;
const DIGITS = '零〇一二三四五六七八九';
const NUMERALS = DIGITS + '十两百千万亿';

/** 儿 that is a full syllable, not an erhua suffix. */
const NON_ERHUA_PAIRS = new Set([
  '女儿', '婴儿', '幼儿', '孤儿', '健儿', '胎儿', '患儿', '宠儿', '少儿', '托儿',
  '育儿', '男儿', '弃儿', '乳儿', '混血儿', '儿儿',
]);
const NON_ERHUA_NEXT = '子童女歌科孙媳化戏时';

/** Reduplicated kinship/baby words where the first T3 does not undergo sandhi. */
const KINSHIP_3 = new Set(['姐', '奶', '姥', '嫂', '婶', '宝', '姊']);

const PARTICLES = '吗吧呢啊呀哇啦嘛哦哟喽啰呐噻吖哒诶喔耶';
const LOCATIVE_NEUTRAL = new Set(['这里', '那里', '哪里', '家里', '心里', '手里', '屋里', '夜里', '嘴里', '这边', '那边', '哪边']);

type Level = 'ok' | 'warn';
interface Option { tone: Tone; level: Level; half?: boolean }

interface Work {
  char: string;
  letters: string;
  baseTone: Tone;
  tone: Tone;
  /** Extra tones accepted besides `tone`, with their level. */
  extra: Option[];
  /** Overrides the default realisation set for `tone` (used by 3-3 sandhi). */
  custom?: Option[];
  notes: string[];
  word: number;
  wordText: string;
  posInWord: number;
  erhua: boolean;
}

function splitNum(p: string): { letters: string; tone: Tone } {
  const m = /^([a-zü]+?)([0-5])?$/i.exec(p.replace('v', 'ü'));
  if (!m) return { letters: p, tone: 5 };
  const t = m[2] === undefined || m[2] === '0' ? 5 : (Number(m[2]) as Tone);
  return { letters: m[1], tone: t };
}

let segmenter: Intl.Segmenter | null = null;
function words(run: string): string[] {
  segmenter ??= new Intl.Segmenter('zh', { granularity: 'word' });
  return [...segmenter.segment(run)].map((s) => s.segment);
}

/** Analyse a Chinese text: base pinyin, tone sandhi, neutral tones and accepted realisations. */
export function analyze(text: string): Analysis {
  const tokens: Token[] = [];
  const syllables: Syllable[] = [];
  let wordCounter = 0;
  let phrase = 0;

  // Split into runs of Han characters and everything else.
  const runs = text.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? [];
  for (const run of runs) {
    if (!HAN.test(run[0])) {
      tokens.push({ kind: 'text', text: run });
      continue;
    }
    const work = buildRun(run, wordCounter);
    wordCounter = (work.at(-1)?.word ?? wordCounter) + 1;
    applyNeutral(work);
    applyBuYi(work);
    applyThirdTone(work);
    work.forEach((w, i) => {
      const syl = finish(w, phrase, i === work.length - 1);
      tokens.push({ kind: 'syl', syl, index: syllables.length });
      syllables.push(syl);
    });
    phrase++;
  }
  return { tokens, syllables };
}

function buildRun(run: string, wordBase: number): Work[] {
  const chars = [...run];
  const py = pinyin(run, { type: 'array', toneType: 'num', toneSandhi: false });
  const segs = words(run);
  const out: Work[] = [];
  let ci = 0;
  segs.forEach((w, wi) => {
    [...w].forEach((ch, pos) => {
      const { letters, tone } = splitNum(py[ci] ?? '');
      out.push({
        char: ch, letters, baseTone: tone, tone, extra: [], notes: [],
        word: wordBase + wi, wordText: w, posInWord: pos, erhua: false,
      });
      ci++;
    });
  });
  // Sanity: pinyin-pro returns one entry per Han char.
  if (ci !== chars.length) console.warn('pinyin/char length mismatch', run);
  return mergeErhua(out);
}

function mergeErhua(ws: Work[]): Work[] {
  const out: Work[] = [];
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    const prev = out.at(-1);
    const next = ws[i + 1];
    if (
      w.char === '儿' && prev && prev.char !== '儿' && !prev.erhua &&
      !NON_ERHUA_PAIRS.has(prev.char + '儿') &&
      !(next && NON_ERHUA_NEXT.includes(next.char))
    ) {
      prev.char += '儿';
      prev.letters = erhuaLetters(prev.letters);
      prev.erhua = true;
      prev.notes.push('儿化 (erhua): 儿 merges into the previous syllable');
      continue;
    }
    out.push(w);
  }
  return out;
}

function erhuaLetters(l: string): string {
  return l.endsWith('r') ? l : l + 'r';
}

function setNeutral(w: Work, kind: 'strict' | 'lexical' | 'optional', why: string) {
  if (w.baseTone === 5 && w.tone === 5) return;
  const base = w.baseTone === 5 ? null : w.baseTone;
  w.tone = 5;
  w.extra = base && kind !== 'strict' ? [{ tone: base, level: kind === 'optional' ? 'ok' : 'warn' }] : [];
  w.notes.push(why);
}

function applyNeutral(ws: Work[]) {
  ws.forEach((w, i) => {
    const prev = ws[i - 1];
    const next = ws[i + 1];
    const wt = w.wordText;
    if (NOT_NEUTRAL_WORDS.has(wt)) return;
    const samePrev = prev && prev.word === w.word;

    // Reduplication: 妈妈, 看看, 星星 (second syllable light).
    if (samePrev && prev.char === w.char && !NUMERALS.includes(w.char) && w.posInWord % 2 === 1) {
      setNeutral(w, 'lexical', 'Reduplication: second syllable is light (neutral)');
      return;
    }
    if (PARTICLES.includes(w.char) && (w.posInWord === [...wt].length - 1)) {
      setNeutral(w, 'strict', `Sentence particle ${w.char} is neutral`);
      return;
    }
    if ('的地得'.includes(w.char) && w.letters === 'de') {
      setNeutral(w, 'strict', `Structural particle ${w.char} is neutral`);
      return;
    }
    if (w.char === '了' && [...wt].length === 1 && !(prev && '不得'.includes(prev.char))) {
      w.letters = 'le';
      setNeutral(w, 'strict', 'Aspect particle 了 (le) is neutral');
      w.baseTone = 5;
      return;
    }
    if (w.char === '着' && [...wt].length === 1 && w.letters === 'zhe') {
      setNeutral(w, 'strict', 'Aspect particle 着 is neutral');
      return;
    }
    if (w.char === '过' && [...wt].length === 1 && prev) {
      setNeutral(w, 'optional', 'Experiential 过 is usually light');
      return;
    }
    if (samePrev && w.char === '们') {
      setNeutral(w, 'strict', 'Plural suffix 们 is neutral');
      return;
    }
    if (samePrev && w.char === '子' && w.posInWord === [...wt].length - 1) {
      setNeutral(w, 'lexical', 'Noun suffix 子 is neutral');
      return;
    }
    if (prev && '来去'.includes(w.char) && '上下进出回过起开'.includes(prev.char) && !next) {
      setNeutral(w, 'optional', `Directional complement ${w.char} is usually light`);
      return;
    }
    if (samePrev && '来去'.includes(w.char) && '上下进出回过起开'.includes(prev.char)) {
      setNeutral(w, 'optional', `Directional complement ${w.char} is usually light`);
      return;
    }
    if (w.char === '个' && (!prev || NUMERALS.includes(prev.char) || '几有两半多各整每做是这那哪'.includes(prev.char))) {
      setNeutral(w, 'optional', 'Measure word 个 is usually light');
      return;
    }
    if (samePrev && LOCATIVE_NEUTRAL.has(prev.char + w.char)) {
      setNeutral(w, 'lexical', `${prev.char + w.char}: second syllable is light`);
      return;
    }
    if (samePrev && NEUTRAL_WORDS.has(prev.char + w.char)) {
      setNeutral(w, 'lexical', `${prev.char + w.char}: second syllable is conventionally neutral`);
      return;
    }
    void next;
  });

  // Underlying 3-3 where the second became neutral: 想想 xiǎng→xiáng, 哪里 nǎ→ná, but 姐姐 stays.
  ws.forEach((w, i) => {
    const next = ws[i + 1];
    if (!next || next.word !== w.word) return;
    if (w.baseTone === 3 && w.tone === 3 && next.baseTone === 3 && next.tone === 5) {
      const kin = w.char === next.char && KINSHIP_3.has(w.char);
      w.tone = kin ? 3 : 2;
      w.custom = [
        { tone: 2, level: 'ok' },
        { tone: 3, level: 'ok', half: true },
      ];
      w.notes.push(kin
        ? 'Kinship reduplication: usually low 3rd before the light syllable (2nd tone also heard)'
        : '3rd-tone sandhi applies before an underlying 3rd tone, even when it is light');
    }
  });
}

function applyBuYi(ws: Work[]) {
  ws.forEach((w, i) => {
    const prev = ws[i - 1];
    const next = ws[i + 1];
    if (w.char === '不') {
      if (!next) return;
      const xbx = prev && prev.char === next.char;
      if (next.baseTone === 4) {
        w.tone = 2;
        w.notes.push('不 before a 4th tone becomes 2nd tone');
      }
      if (xbx) {
        w.extra.push({ tone: 5, level: 'ok' });
        w.notes.push('In A不A questions 不 is often light');
      }
      return;
    }
    if (w.char !== '一') return;
    if (!next) {
      w.notes.push('一 at the end of a phrase keeps 1st tone');
      return;
    }
    if (prev && (NUMERALS.includes(prev.char) || '第周统唯万之期'.includes(prev.char))) {
      w.notes.push('一 as part of a number or ordinal keeps 1st tone');
      return;
    }
    if (DIGITS.includes(next.char)) {
      w.notes.push('一 in a digit sequence keeps 1st tone');
      return;
    }
    if (prev && prev.char === next.char) {
      w.tone = 5;
      w.extra.push({ tone: next.baseTone === 4 ? 2 : 4, level: 'ok' });
      w.notes.push('一 between a repeated verb (看一看) is light');
      return;
    }
    const nextNext = ws[i + 2];
    if (next.char === '年' && nextNext?.char === '级') {
      w.notes.push('一年级 (first grade) is ordinal: 1st tone');
      return;
    }
    const sandhiTone: Tone = next.baseTone === 4 || next.baseTone === 5 ? 2 : 4;
    if ('月号楼'.includes(next.char)) {
      w.extra.push({ tone: sandhiTone, level: 'ok' });
      w.notes.push(`一${next.char} as an ordinal/date keeps 1st tone (sandhi form also accepted)`);
      return;
    }
    w.tone = sandhiTone;
    w.notes.push(sandhiTone === 2 ? '一 before a 4th tone becomes 2nd tone' : '一 before tones 1-3 becomes 4th tone');
  });
}

/** Third-tone sandhi over runs of consecutive 3rd tones within a phrase. */
function applyThirdTone(ws: Work[]) {
  let i = 0;
  while (i < ws.length) {
    if (ws[i].tone !== 3) { i++; continue; }
    let j = i;
    while (j + 1 < ws.length && ws[j + 1].tone === 3) j++;
    for (let k = i; k < j; k++) {
      const w = ws[k];
      const sameWord = w.word === ws[k + 1].word;
      const wordLen = [...w.wordText].length;
      const halfOk = !sameWord || (wordLen >= 3 && w.posInWord === 0);
      w.tone = 2;
      w.custom = [
        { tone: 2, level: 'ok' },
        { tone: 3, level: halfOk ? 'ok' : 'warn', half: true },
      ];
      w.notes.push(sameWord
        ? '3rd tone before 3rd tone becomes 2nd tone (3-3 sandhi)'
        : '3rd tone before 3rd tone: 2nd tone, or a low half-3rd when the following 3rd itself changes');
    }
    i = j + 1;
  }
}

function realize(t: Tone, phraseFinal: boolean, level: Level, halfOnly = false): Accepted[] {
  const min = (a: Level, b: Level): Level => (a === 'warn' || b === 'warn' ? 'warn' : 'ok');
  switch (t) {
    case 1: return [{ r: 'T1', level }];
    case 2: return [{ r: 'T2', level }];
    case 4: return [{ r: 'T4', level }];
    case 5: return [{ r: 'T5', level }];
    case 3:
      if (halfOnly) return [{ r: 'T3half', level }];
      return phraseFinal
        ? [{ r: 'T3full', level }, { r: 'T3half', level }]
        : [{ r: 'T3half', level }, { r: 'T3full', level: min(level, 'warn') }];
  }
}

function finish(w: Work, phrase: number, phraseFinal: boolean): Syllable {
  const opts: Option[] = w.custom ?? [{ tone: w.tone, level: 'ok' }, ...w.extra];
  const accept: Accepted[] = [];
  for (const o of opts) {
    for (const a of realize(o.tone, phraseFinal, o.level, o.half)) {
      const existing = accept.find((x) => x.r === a.r);
      if (!existing) accept.push(a);
      else if (a.level === 'ok') existing.level = 'ok';
    }
  }
  return {
    char: w.char, letters: w.letters, baseTone: w.baseTone, tone: w.tone, accept,
    notes: w.notes, word: w.word, phrase, phraseFinal, erhua: w.erhua,
  };
}

const MARKS: Record<string, string[]> = {
  a: ['ā', 'á', 'ǎ', 'à'], e: ['ē', 'é', 'ě', 'è'], i: ['ī', 'í', 'ǐ', 'ì'],
  o: ['ō', 'ó', 'ǒ', 'ò'], u: ['ū', 'ú', 'ǔ', 'ù'], ü: ['ǖ', 'ǘ', 'ǚ', 'ǜ'],
};

/** Render pinyin letters with a tone mark (neutral = unmarked). */
export function toneMark(letters: string, tone: Tone): string {
  if (tone === 5) return letters;
  const idx =
    letters.search(/[ae]/) >= 0 ? letters.search(/[ae]/)
      : letters.includes('ou') ? letters.indexOf('o')
        : Math.max(...['i', 'o', 'u', 'ü'].map((v) => letters.lastIndexOf(v)));
  if (idx < 0) return letters;
  const v = letters[idx];
  return letters.slice(0, idx) + MARKS[v][tone - 1] + letters.slice(idx + 1);
}

export const REALIZATION_LABEL: Record<Realization, string> = {
  T1: 'high level (55)', T2: 'rising (35)', T3full: 'full dipping 3rd (214)',
  T3half: 'low / creaky half-3rd (21)', T4: 'falling (51)', T5: 'neutral (light)',
};
