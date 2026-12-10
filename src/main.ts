import { analyze, REALIZATION_LABEL, toneMark } from './text/analyze';
import type { Analysis, Syllable } from './text/types';
import { trackPitch, type PitchTrack } from './audio/pitch';
import { decodeFile, play, startRecording, type Recording } from './audio/record';
import { Aligner } from './asr/align';
import { MODELS, PhoneModel, type ModelId } from './asr/model';
import { evaluate, type Evaluation, type SylResult } from './score/evaluate';
import { drawOverview, drawSyllable } from './ui/plot';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const SAMPLES: [string, string][] = [
  ['Greeting', '你好！我很高兴认识你。'],
  ['3-3 chain', '我也想买五把小雨伞。'],
  ['一 and 不', '一天一夜，他一句话也不说，不是不想说。'],
  ['Neutral tones', '我的朋友们都喜欢吃妈妈做的饺子。'],
  ['Short story', '小狗跑到河边，看了看水里的影子，以为那是另一只狗。'],
];

const model = new PhoneModel();
let analysis: Analysis = { tokens: [], syllables: [] };
let audio: Float32Array | null = null;
let track: PitchTrack | null = null;
let evaluation: Evaluation | null = null;
let selected: number | null = null;
let recording: Recording | null = null;

// ---------- model status ----------
function modelId(): ModelId {
  const v = localStorage.getItem('hanyuyin-model');
  return v === 'xlsr' ? 'xlsr' : 'tiny';
}

function renderModelStatus() {
  const el = $('model-status');
  const s = model.state;
  const sel = `<select id="model-select" title="Sound model">${(Object.keys(MODELS) as ModelId[])
    .map((k) => `<option value="${k}" ${k === modelId() ? 'selected' : ''}>${MODELS[k].label}</option>`).join('')}</select>`;
  let html = '';
  if (s.kind === 'loading') {
    const pct = s.total ? Math.round((100 * s.loaded) / s.total) : 0;
    html = `<span class="pill loading"><span class="bar" style="--p:${pct}%"></span>${s.text ?? `Sound checks loading… ${pct}%`}</span>`;
  } else if (s.kind === 'ready') html = `<span class="pill ready">Tones + sounds ready</span>`;
  else if (s.kind === 'error') html = `<span class="pill error" title="${escapeHtml(s.message)}">Sound model failed: tones only</span> <button id="model-retry" class="link">Retry</button>`;
  else html = `<span class="pill">Tones ready</span>`;
  el.innerHTML = html + sel;
  $('model-select').onchange = (e) => {
    localStorage.setItem('hanyuyin-model', (e.target as HTMLSelectElement).value);
    void model.load(modelId());
  };
  const retry = document.getElementById('model-retry');
  if (retry) retry.onclick = () => void model.load(modelId());
}

model.onChange(() => {
  renderModelStatus();
  updateRescoreBanner();
});

// ---------- text & expected reading ----------
const TONE_CLASS = ['', 't1', 't2', 't3', 't4', 't5'];

function renderExpected() {
  const box = $('expected');
  box.innerHTML = '';
  analysis.tokens.forEach((tok) => {
    if (tok.kind === 'text') {
      const t = tok.text.trim();
      if (t) box.insertAdjacentHTML('beforeend', `<span class="punct">${escapeHtml(t)}</span>`);
      return;
    }
    const s = tok.syl;
    const changed = s.tone !== s.baseTone;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `syl ${changed ? 'changed' : ''}`;
    btn.innerHTML = `<span class="py ${TONE_CLASS[s.tone]}">${toneMark(s.letters, s.tone)}</span>
      <span class="hz">${s.char}</span>
      ${changed ? `<span class="base">${toneMark(s.letters, s.baseTone)}</span>` : '<span class="base"></span>'}`;
    btn.onclick = () => showSylNote(s, btn);
    box.appendChild(btn);
  });
  $('expected-hint').hidden = analysis.syllables.length === 0;
}

function showSylNote(s: Syllable, btn: HTMLElement) {
  document.querySelectorAll('#expected .syl.sel').forEach((e) => e.classList.remove('sel'));
  btn.classList.add('sel');
  const note = $('syl-note');
  const accepted = s.accept
    .map((a) => `<li class="${a.level}">${REALIZATION_LABEL[a.r]}${a.level === 'warn' ? ' <em>(acceptable, not standard here)</em>' : ''}</li>`)
    .join('');
  note.innerHTML = `<div><strong class="big-hz">${s.char}</strong>
    dictionary <b>${toneMark(s.letters, s.baseTone)}</b> → read <b>${toneMark(s.letters, s.tone)}</b></div>
    ${s.notes.length ? `<ul class="why">${s.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : '<p class="muted">No tone change here.</p>'}
    <div class="muted">Accepted pronunciations:</div><ul class="acc">${accepted}</ul>`;
  note.hidden = false;
}

function onTextChange() {
  const text = $<HTMLTextAreaElement>('text').value;
  localStorage.setItem('hanyuyin-text', text);
  analysis = analyze(text);
  $('syl-note').hidden = true;
  renderExpected();
  // A new text invalidates old results.
  evaluation = null;
  audio = null;
  $('result-card').hidden = true;
}

// ---------- recording ----------
async function toggleRecord() {
  const btn = $('rec');
  if (recording) {
    const r = recording;
    recording = null;
    btn.classList.remove('on');
    $('rec-label').textContent = 'Record';
    $('meter-fill').style.width = '0';
    const pcm = await r.stop();
    await score(pcm);
    return;
  }
  if (!analysis.syllables.length) {
    alertMsg('Enter some Chinese text first.');
    return;
  }
  try {
    recording = await startRecording((lv) => ($('meter-fill').style.width = `${Math.round(lv * 100)}%`));
    btn.classList.add('on');
    $('rec-label').textContent = 'Stop';
  } catch (e) {
    alertMsg(`Could not use the microphone: ${(e as Error).message}`);
  }
}

async function score(pcm: Float32Array) {
  audio = pcm;
  $('result-card').hidden = false;
  $('results').innerHTML = '<p class="muted">Analysing…</p>';
  await new Promise((r) => setTimeout(r, 20));
  track = trackPitch(pcm);
  await runEvaluation();
}

async function runEvaluation() {
  if (!audio || !track) return;
  let alignment = null;
  if (model.state.kind === 'ready' && model.vocab) {
    try {
      const post = await model.run(audio);
      alignment = new Aligner(model.vocab).align(post, analysis.syllables);
    } catch (e) {
      console.warn('Sound model failed, falling back to tones only', e);
    }
  }
  const ev = evaluate(analysis.syllables, track, alignment);
  if (typeof ev === 'string') {
    evaluation = null;
    $('results').innerHTML = `<p class="error">${escapeHtml(ev)}</p>`;
    $('scores').innerHTML = '';
    return;
  }
  evaluation = ev;
  selected = null;
  renderResults();
}

function updateRescoreBanner() {
  const b = $('rescore-banner');
  if (!evaluation || evaluation.usedModel) { b.hidden = true; return; }
  if (model.state.kind === 'ready') {
    b.innerHTML = 'The sound model is ready. <button class="primary small" id="rescore">Check sounds for this recording</button>';
    b.hidden = false;
    $('rescore').onclick = () => void runEvaluation();
  } else if (model.state.kind === 'loading') {
    b.innerHTML = 'Tones checked. Sounds (initials and finals) will be checked once the sound model finishes loading.';
    b.hidden = false;
  } else b.hidden = true;
}

const VERDICT_ICON = { good: '✓', warn: '~', unsure: '?', bad: '✗' } as const;

function renderResults() {
  if (!evaluation) return;
  const ev = evaluation;
  $('scores').innerHTML = `<div class="score"><b>${Math.round(ev.toneScore * 100)}</b><span>tones</span></div>` +
    (ev.soundScore !== null ? `<div class="score"><b>${Math.round(ev.soundScore * 100)}</b><span>sounds</span></div>` : '');
  const box = $('results');
  box.innerHTML = '';
  ev.results.forEach((r, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const soundBad = [r.initial, r.final].some((p) => p && p.verdict === 'bad');
    const soundWarn = [r.initial, r.final].some((p) => p && p.verdict === 'warn');
    btn.className = `syl v-${r.toneVerdict} ${soundBad ? 's-bad' : soundWarn ? 's-warn' : ''} ${selected === i ? 'sel' : ''}`;
    btn.innerHTML = `<span class="py">${toneMark(r.syl.letters, r.syl.tone)}</span>
      <span class="hz">${r.syl.char}</span><span class="mark">${VERDICT_ICON[r.toneVerdict]}</span>`;
    btn.onclick = () => { selected = i; renderResults(); };
    if (i > 0 && ev.results[i - 1].syl.phrase !== r.syl.phrase) box.insertAdjacentHTML('beforeend', '<span class="gap"></span>');
    box.appendChild(btn);
  });
  drawOverview($<HTMLCanvasElement>('overview'), ev.results, selected);
  renderDetail();
  updateRescoreBanner();
}

function renderDetail() {
  const d = $('detail');
  if (selected === null || !evaluation || !audio) { d.hidden = true; return; }
  const r: SylResult = evaluation.results[selected];
  const hop = track!.hop;
  const sound = (label: string, p: SylResult['initial']) => p
    ? `<li class="${p.verdict}"><b>${label} ${escapeHtml(p.phone)}</b>: ${p.verdict === 'good' ? 'clear' : p.heard ? `sounded closer to <b>${escapeHtml(p.heard)}</b>` : 'unclear'}</li>`
    : '';
  d.innerHTML = `
    <div class="detail-head">
      <span class="big-hz">${r.syl.char}</span>
      <span class="py big">${toneMark(r.syl.letters, r.syl.tone)}</span>
      <button class="ghost small" id="play-syl">▶ Your syllable</button>
      <button class="ghost small" id="play-all">▶ Whole recording</button>
    </div>
    <p class="verdict v-${r.toneVerdict}">${escapeHtml(r.toneMsg)}</p>
    ${r.syl.notes.length ? `<ul class="why">${r.syl.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : ''}
    ${r.initial || r.final ? `<ul class="sounds">${sound('Initial', r.initial)}${sound('Final', r.final)}</ul>` : '<p class="muted">Sound checks need the sound model.</p>'}
    <canvas id="syl-plot" height="150"></canvas>
    <p class="muted small">Your pitch (line, on a 1–5 scale of your own voice range) against the accepted tone shapes (green bands; amber = acceptable but not standard).${r.tone.creak > 0.25 ? ' Creaky voice detected (marks along the bottom).' : ''}</p>`;
  d.hidden = false;
  $('play-syl').onclick = () => play(audio!, r.span.start * hop, (r.span.end + 4) * hop);
  $('play-all').onclick = () => play(audio!);
  drawSyllable($<HTMLCanvasElement>('syl-plot'), r);
}

// ---------- misc ----------
function speak() {
  const text = $<HTMLTextAreaElement>('text').value.trim();
  if (!text || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN';
  u.rate = 0.85;
  const v = speechSynthesis.getVoices().find((x) => /zh[-_]CN/i.test(x.lang));
  if (v) u.voice = v;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function alertMsg(m: string) {
  $('result-card').hidden = false;
  $('results').innerHTML = `<p class="error">${escapeHtml(m)}</p>`;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function init() {
  const ta = $<HTMLTextAreaElement>('text');
  ta.value = localStorage.getItem('hanyuyin-text') ?? SAMPLES[0][1];
  let timer = 0;
  ta.oninput = () => { clearTimeout(timer); timer = window.setTimeout(onTextChange, 250); };
  const samples = $('samples');
  for (const [label, text] of SAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = label;
    b.onclick = () => { ta.value = text; onTextChange(); };
    samples.appendChild(b);
  }
  $('rec').onclick = () => void toggleRecord();
  $('tts').onclick = speak;
  $<HTMLInputElement>('file').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) await score(await decodeFile(f));
  };
  window.addEventListener('resize', () => evaluation && renderResults());
  onTextChange();
  renderModelStatus();
  // Load the sound model in the background once the page is interactive.
  const start = () => void model.load(modelId());
  if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 1500 });
  else setTimeout(start, 300);
}

init();
