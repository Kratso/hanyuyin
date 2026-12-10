import type { Posteriors, Vocab } from './align';

const HF = 'https://huggingface.co/mnaoizyyy/charsiu-js-models/resolve/main/';

export const MODELS = {
  tiny: { url: HF + 'zh_w2v2_tiny_fc_10ms/model_quantized.onnx', bytes: 40.5e6, label: 'Fast (40 MB)' },
  xlsr: { url: HF + 'zh_xlsr_fc_10ms/model_quantized.onnx', bytes: 357e6, label: 'Accurate (357 MB)' },
} as const;
export type ModelId = keyof typeof MODELS;

export type ModelState =
  | { kind: 'idle' }
  | { kind: 'loading'; loaded: number; total: number; text?: string }
  | { kind: 'ready' }
  | { kind: 'error'; message: string };

type Listener = (s: ModelState) => void;

export class PhoneModel {
  state: ModelState = { kind: 'idle' };
  vocab: Vocab | null = null;
  private worker: Worker | null = null;
  private listeners = new Set<Listener>();
  private pending = new Map<number, { resolve: (p: Posteriors) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(s: ModelState) {
    this.state = s;
    for (const l of this.listeners) l(s);
  }

  async load(id: ModelId) {
    this.worker?.terminate();
    this.pending.forEach((p) => p.reject(new Error('Model reloaded')));
    this.pending.clear();
    const m = MODELS[id];
    this.set({ kind: 'loading', loaded: 0, total: m.bytes });
    try {
      this.vocab ??= await fetch(import.meta.env.BASE_URL + 'models/vocab_zh.json').then((r) => r.json());
    } catch {
      this.set({ kind: 'error', message: 'Could not load the phone list.' });
      return;
    }
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    w.onmessage = (ev) => {
      const d = ev.data;
      if (d.type === 'progress') this.set({ kind: 'loading', loaded: d.loaded, total: d.total });
      else if (d.type === 'status') this.set({ kind: 'loading', loaded: 1, total: 1, text: d.text });
      else if (d.type === 'ready') this.set({ kind: 'ready' });
      else if (d.type === 'result') {
        this.pending.get(d.id)?.resolve({ frames: d.frames, vocab: d.vocab, logp: d.logp });
        this.pending.delete(d.id);
      } else if (d.type === 'error') {
        if (d.id && this.pending.has(d.id)) {
          this.pending.get(d.id)!.reject(new Error(d.error));
          this.pending.delete(d.id);
        } else this.set({ kind: 'error', message: d.error });
      }
    };
    w.onerror = (e) => this.set({ kind: 'error', message: e.message || 'Model worker failed' });
    w.postMessage({ type: 'load', url: m.url, expectedBytes: m.bytes });
  }

  run(audio: Float32Array): Promise<Posteriors> {
    if (this.state.kind !== 'ready' || !this.worker) return Promise.reject(new Error('Model not ready'));
    const id = this.nextId++;
    const copy = audio.slice();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ type: 'run', id, audio: copy }, [copy.buffer]);
    });
  }
}
