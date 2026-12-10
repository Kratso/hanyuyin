import type { SylResult } from '../score/evaluate';
import type { Realization } from '../text/types';

const VERDICT_COLOR = { good: '#2f9e6a', warn: '#d39b1f', unsure: '#d3b04a', bad: '#d64545' } as const;

function setup(canvas: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight || Number(canvas.getAttribute('height')) || 160;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function grid(ctx: CanvasRenderingContext2D, w: number, h: number, y: (lv: number) => number, left = 22) {
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (let lv = 1; lv <= 5; lv++) {
    ctx.strokeStyle = lv === 3 ? '#d9d4ca' : '#ebe7df';
    ctx.beginPath(); ctx.moveTo(left, y(lv)); ctx.lineTo(w, y(lv)); ctx.stroke();
    ctx.fillStyle = '#9a948a';
    ctx.fillText(String(lv), 6, y(lv));
  }
}

/** Whole-utterance pitch overview with syllable spans. */
export function drawOverview(canvas: HTMLCanvasElement, results: SylResult[], selected: number | null) {
  const { ctx, w, h } = setup(canvas);
  if (!results.length) return;
  const t0 = results[0].span.start - 10, t1 = results[results.length - 1].span.end + 10;
  const left = 22;
  const x = (f: number) => left + ((f - t0) / (t1 - t0)) * (w - left - 4);
  const y = (lv: number) => h - 18 - ((lv - 0.5) / 5) * (h - 30);
  grid(ctx, w, h, y, left);
  results.forEach((r, i) => {
    const color = VERDICT_COLOR[r.toneVerdict];
    if (selected === i) {
      ctx.fillStyle = 'rgba(60,50,30,0.07)';
      ctx.fillRect(x(r.span.start), 0, x(r.span.end) - x(r.span.start), h);
    }
    ctx.fillStyle = '#6b655c';
    ctx.font = '13px "Noto Sans SC", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(r.syl.char, (x(r.span.start) + x(r.span.end)) / 2, h - 7);
    ctx.textAlign = 'left';
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    let pen = false;
    r.tone.levels.forEach((lv, k) => {
      const f = r.rhyme.start + k;
      if (Number.isNaN(lv)) { pen = false; return; }
      const px = x(f), py = y(Math.max(0.4, Math.min(5.6, lv)));
      if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true;
    });
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#e2ddd3';
    ctx.beginPath(); ctx.moveTo(x(r.span.end), 6); ctx.lineTo(x(r.span.end), h - 18); ctx.stroke();
  });
}

const TEMPLATE_SHAPES: Record<Realization, number[]> = {
  T1: [4.6, 4.6, 4.6, 4.6, 4.6], T2: [3, 2.9, 3.3, 4.1, 4.9], T3full: [2.4, 1.6, 1.2, 2, 3.6],
  T3half: [2.1, 1.6, 1.3, 1.1, 1], T4: [4.9, 4.5, 3.6, 2.5, 1.4], T5: [3, 3, 2.8, 2.6, 2.5],
};

/** One syllable: your contour vs the accepted tone shapes. */
export function drawSyllable(canvas: HTMLCanvasElement, r: SylResult) {
  const { ctx, w, h } = setup(canvas);
  const left = 22;
  const y = (lv: number) => h - 12 - ((lv - 0.5) / 5) * (h - 24);
  grid(ctx, w, h, y, left);
  const xs = (k: number, n: number) => left + 8 + (k / Math.max(1, n - 1)) * (w - left - 20);
  for (const a of r.syl.accept) {
    const t = TEMPLATE_SHAPES[a.r];
    ctx.strokeStyle = a.level === 'ok' ? 'rgba(47,158,106,0.35)' : 'rgba(211,155,31,0.35)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    t.forEach((lv, k) => (k ? ctx.lineTo(xs(k, 5), y(lv)) : ctx.moveTo(xs(k, 5), y(lv))));
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  const lv = r.tone.levels;
  ctx.strokeStyle = VERDICT_COLOR[r.toneVerdict];
  ctx.lineWidth = 3;
  ctx.beginPath();
  let pen = false;
  lv.forEach((v, k) => {
    if (Number.isNaN(v)) { pen = false; return; }
    const px = xs(k, lv.length), py = y(Math.max(0.4, Math.min(5.6, v)));
    if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    pen = true;
  });
  ctx.stroke();
  // Mark unvoiced/creaky frames along the bottom.
  ctx.fillStyle = 'rgba(120,100,80,0.35)';
  lv.forEach((v, k) => { if (Number.isNaN(v)) ctx.fillRect(xs(k, lv.length) - 1, h - 8, 3, 4); });
}
