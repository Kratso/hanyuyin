// Pinyin syllable -> charsiu Mandarin phone labels (initial + tonal final).
// Mapping tables adapted from charsiu (MIT, (c) 2021 jzhu) via charsiu-js (MIT).
import type { Tone } from '../text/types';

export const INITIALS = ['b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x',
  'zh', 'ch', 'sh', 'r', 'z', 'c', 's'];
const INITIAL_SET = new Set(INITIALS);

const TRANSFORM: Record<string, string> = {
  ju: 'jv', qu: 'qv', xu: 'xv', jue: 'jve', que: 'qve', xue: 'xve',
  quan: 'qvan', xuan: 'xvan', juan: 'jvan', qun: 'qvn', xun: 'xvn', jun: 'jvn',
  yuan: 'van', yue: 've', yun: 'vn', you: 'iou', yan: 'ian', yin: 'in',
  wa: 'ua', wo: 'uo', wai: 'uai', weng: 'ueng', wang: 'uang', wu: 'u',
  yu: 'v', yi: 'i', yo: 'io', ya: 'ia', ye: 'ie', yao: 'iao', yang: 'iang',
  ying: 'ing', yong: 'iong', wei: 'ui', wan: 'uan', wen: 'un',
  zhi: 'zhiii', chi: 'chiii', shi: 'shiii', ri: 'riii', zi: 'zii', ci: 'cii', si: 'sii',
};

/** Final spellings that differ in the model's phone set. */
const FINAL_FIX: Record<string, string> = { iu: 'iou', 'u:e': 've', 'u:': 'v', ue: 've' };

export interface SylPhones {
  initial: string | null;
  /** Tone-less final label, e.g. "ao", "iii". */
  final: string;
  /** Extra phones after the final (erhua "rr"). */
  tail: string[];
}

/** Split pinyin letters (ü allowed, optional erhua "r") into model phones. */
export function sylPhones(lettersIn: string, erhua: boolean): SylPhones {
  let letters = lettersIn.toLowerCase().replace(/ü/g, 'v');
  const tail: string[] = [];
  if (letters === 'er' || letters === 'r') return { initial: null, final: 'e', tail: ['rr'] };
  if (erhua && letters.endsWith('r')) {
    letters = letters.slice(0, -1);
    tail.push('rr');
  }
  letters = TRANSFORM[letters] ?? letters;
  let initial: string | null = null;
  if (INITIAL_SET.has(letters.slice(0, 2))) initial = letters.slice(0, 2);
  else if (INITIAL_SET.has(letters[0])) initial = letters[0];
  let final = initial ? letters.slice(initial.length) : letters;
  // After j/q/x, "u" is ü.
  if (initial && 'jqx'.includes(initial) && final.startsWith('u')) final = 'v' + final.slice(1);
  final = FINAL_FIX[final] ?? final;
  if (final === 'ueng') final = 'ong';
  if (final === 'io') final = 'iou';
  return { initial, final, tail };
}

export function finalLabel(final: string, tone: Tone): string {
  return final + tone;
}

/** Human-friendly name of a model phone for feedback ("zh", "ü", "-i"). */
export function prettyPhone(p: string): string {
  const base = p.replace(/[1-5]$/, '');
  if (base === 'iii' || base === 'ii') return '-i';
  if (base === 'rr') return 'r (erhua)';
  return base.replace(/v/g, 'ü');
}
