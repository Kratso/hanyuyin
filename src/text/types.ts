/** Lexical tone: 1-4, and 5 for the neutral (light) tone. */
export type Tone = 1 | 2 | 3 | 4 | 5;

/**
 * How a syllable's tone can be physically realised.
 * T3full = dipping 214, T3half = low (often creaky) 21 / 211 "half-third".
 */
export type Realization = 'T1' | 'T2' | 'T3full' | 'T3half' | 'T4' | 'T5';

export interface Accepted {
  r: Realization;
  /** ok = standard; warn = understandable but not the standard choice here. */
  level: 'ok' | 'warn';
}

export interface Syllable {
  char: string;
  /** Pinyin letters without tone, e.g. "hao" ("r" appended for erhua). */
  letters: string;
  baseTone: Tone;
  /** Expected surface tone after sandhi and neutral-tone rules. */
  tone: Tone;
  accept: Accepted[];
  /** Human-readable reasons for any change from the base tone. */
  notes: string[];
  /** Index of the word this syllable belongs to (global across the text). */
  word: number;
  /** Index of the phrase (stretch between punctuation). */
  phrase: number;
  /** True when this is the last syllable of a phrase. */
  phraseFinal: boolean;
  erhua: boolean;
}

export type Token =
  | { kind: 'syl'; syl: Syllable; index: number }
  | { kind: 'text'; text: string };

export interface Analysis {
  tokens: Token[];
  syllables: Syllable[];
}
