import type { PitchTrack } from './pitch';

export interface Span { start: number; end: number }

/**
 * Model-free syllable segmentation: split the speech region into `n` syllables,
 * placing boundaries at energy dips and voicing breaks, with durations kept
 * reasonably even. Used until the acoustic model has loaded.
 */
export function segmentSyllables(track: PitchTrack, n: number): Span[] | null {
  const T = track.db.length;
  if (n === 0 || T === 0) return null;
  // Speech region: first/last frame above -35 dB.
  let a = 0, b = T - 1;
  while (a < T && track.db[a] < -35) a++;
  while (b > a && track.db[b] < -35) b--;
  b++;
  const L = b - a;
  if (L < n * 4) return null;

  // Smoothed energy and boundary cost per frame (low = good place for a boundary).
  const sm = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    let s = 0, c = 0;
    for (let k = -2; k <= 2; k++) { const j = a + i + k; if (j >= 0 && j < T) { s += track.db[j]; c++; } }
    sm[i] = s / c;
  }
  const bcost = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    const voiced = track.f0[a + i] > 0 ? 1 : 0;
    // Map energy: -50 dB -> 0, 0 dB -> 1.
    bcost[i] = Math.max(0, Math.min(1, (sm[i] + 50) / 50)) * 2 + voiced * 0.8;
    // Local minimum bonus.
    if (i > 2 && i < L - 3 && sm[i] <= sm[i - 3] && sm[i] <= sm[i + 3]) bcost[i] -= 0.6;
  }
  // Silent frames inside a syllable are costly (pauses should fall between syllables).
  const silentPrefix = new Float32Array(L + 1);
  for (let i = 0; i < L; i++) silentPrefix[i + 1] = silentPrefix[i] + (sm[i] < -40 ? 1 : 0);

  const mean = L / n;
  const minLen = Math.max(4, Math.floor(mean * 0.3));
  const maxLen = Math.max(minLen + 1, Math.ceil(mean * 3));
  const segCost = (s: number, e: number) => {
    const len = e - s;
    const r = Math.log(len / mean);
    // Silence counts only in the middle of a syllable (ends may hold a pause).
    const inner = silentPrefix[Math.max(s, e - 3)] - silentPrefix[Math.min(e, s + 3)];
    return 1.5 * r * r + 0.15 * Math.max(0, inner);
  };

  const INF = 1e18;
  const D = new Float64Array((n + 1) * (L + 1)).fill(INF);
  const B = new Int32Array((n + 1) * (L + 1));
  D[0] = 0;
  for (let k = 1; k <= n; k++) {
    for (let e = k * minLen; e <= L; e++) {
      const bc = e === L ? 0 : bcost[e];
      let best = INF, arg = -1;
      for (let s = Math.max(0, e - maxLen); s <= e - minLen; s++) {
        const prev = D[(k - 1) * (L + 1) + s];
        if (prev >= INF) continue;
        const v = prev + segCost(s, e) + bc;
        if (v < best) { best = v; arg = s; }
      }
      D[k * (L + 1) + e] = best;
      B[k * (L + 1) + e] = arg;
    }
  }
  if (D[n * (L + 1) + L] >= INF) return null;
  const spans: Span[] = [];
  let e = L;
  for (let k = n; k >= 1; k--) {
    const s = B[k * (L + 1) + e];
    spans.unshift({ start: a + s, end: a + e });
    e = s;
  }
  // Trim leading/trailing silence inside each span.
  for (const sp of spans) {
    while (sp.end - sp.start > 3 && track.db[sp.start] < -40) sp.start++;
    while (sp.end - sp.start > 3 && track.db[sp.end - 1] < -40) sp.end--;
  }
  return spans;
}

/** Without phone alignment, approximate the rhyme as the voiced part of the syllable. */
export function voicedPart(track: PitchTrack, sp: Span): Span {
  // Keep unvoiced frames at the end: creaky low 3rd tones often lose periodic voicing there.
  let s = sp.start;
  const e = sp.end;
  while (s < e && track.f0[s] === 0) s++;
  return e - s >= 3 ? { start: s, end: e } : sp;
}
