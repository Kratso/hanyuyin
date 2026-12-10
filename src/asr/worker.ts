/// <reference lib="webworker" />
// Loads the Mandarin phone model in the background and runs inference off the main thread.
import * as ort from 'onnxruntime-web/wasm';
import { logSoftmax } from './align';

declare const self: DedicatedWorkerGlobalScope;

ort.env.wasm.numThreads = 1; // GitHub Pages cannot enable cross-origin isolation.

const CACHE = 'hanyuyin-models-v1';
let session: ort.InferenceSession | null = null;

async function fetchWithProgress(url: string, expected: number): Promise<ArrayBuffer> {
  const cache = 'caches' in self ? await caches.open(CACHE) : null;
  const hit = await cache?.match(url);
  if (hit) {
    self.postMessage({ type: 'progress', loaded: 1, total: 1, cached: true });
    return hit.arrayBuffer();
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || expected;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    const now = performance.now();
    if (now - lastPost > 100) { self.postMessage({ type: 'progress', loaded, total }); lastPost = now; }
  }
  const buf = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  try {
    await cache?.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
  } catch { /* quota or private mode: just skip caching */ }
  self.postMessage({ type: 'progress', loaded, total });
  return buf.buffer;
}

function normalize(x: Float32Array): Float32Array {
  let mean = 0;
  for (const v of x) mean += v;
  mean /= x.length || 1;
  let vs = 0;
  for (const v of x) vs += (v - mean) ** 2;
  const std = Math.sqrt(vs / (x.length || 1) + 1e-7);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = (x[i] - mean) / std;
  return out;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.type === 'load') {
      const buf = await fetchWithProgress(msg.url, msg.expectedBytes);
      self.postMessage({ type: 'status', text: 'Starting model…' });
      session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
      self.postMessage({ type: 'ready' });
    } else if (msg.type === 'run') {
      if (!session) throw new Error('Model not loaded');
      const audio = normalize(msg.audio as Float32Array);
      const input = new ort.Tensor('float32', audio, [1, audio.length]);
      const out = await session.run({ [session.inputNames[0]]: input });
      const logits = out[session.outputNames[0]];
      const [, frames, vocab] = logits.dims as number[];
      const logp = logSoftmax(logits.data as Float32Array, frames, vocab);
      self.postMessage({ type: 'result', id: msg.id, frames, vocab, logp }, [logp.buffer]);
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, error: (e as Error).message ?? String(e) });
  }
};
