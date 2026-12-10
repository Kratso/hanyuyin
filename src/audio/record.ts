const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('tap', Tap);
`;

export interface Recording {
  stop(): Promise<Float32Array>;
  cancel(): void;
}

/** Start recording from the microphone. `onLevel` receives a 0..1 level for a meter. */
export async function startRecording(onLevel: (level: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Processing filters smear pitch and can erase creaky voice, so turn them off.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'tap');
  const chunks: Float32Array[] = [];
  node.port.onmessage = (e) => {
    const c = e.data as Float32Array;
    chunks.push(c);
    let m = 0;
    for (const v of c) m = Math.max(m, Math.abs(v));
    onLevel(Math.min(1, m * 1.5));
  };
  src.connect(node);
  const rate = ctx.sampleRate;
  const close = () => {
    stream.getTracks().forEach((t) => t.stop());
    node.disconnect();
    src.disconnect();
    void ctx.close();
  };
  return {
    async stop() {
      close();
      const n = chunks.reduce((a, c) => a + c.length, 0);
      const all = new Float32Array(n);
      let o = 0;
      for (const c of chunks) { all.set(c, o); o += c.length; }
      return resampleTo16k(all, rate);
    },
    cancel: close,
  };
}

export async function resampleTo16k(x: Float32Array, rate: number): Promise<Float32Array> {
  if (rate === 16000) return x;
  if (x.length === 0) return x;
  const frames = Math.ceil((x.length * 16000) / rate);
  const off = new OfflineAudioContext(1, frames, 16000);
  const buf = off.createBuffer(1, x.length, rate);
  buf.copyToChannel(new Float32Array(x), 0);
  const s = off.createBufferSource();
  s.buffer = buf;
  s.connect(off.destination);
  s.start();
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}

/** Decode an uploaded audio file to 16 kHz mono. */
export async function decodeFile(file: File): Promise<Float32Array> {
  const ctx = new AudioContext();
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
    }
    return resampleTo16k(mono, buf.sampleRate);
  } finally {
    void ctx.close();
  }
}

let playCtx: AudioContext | null = null;
let playing: AudioBufferSourceNode | null = null;
/** Play a slice of 16 kHz audio (seconds). */
export function play(audio: Float32Array, from = 0, to = audio.length / 16000) {
  playCtx ??= new AudioContext();
  playing?.stop();
  const a = Math.max(0, Math.floor(from * 16000));
  const b = Math.min(audio.length, Math.ceil(to * 16000));
  const buf = playCtx.createBuffer(1, Math.max(1, b - a), 16000);
  buf.copyToChannel(audio.slice(a, b), 0);
  const s = playCtx.createBufferSource();
  s.buffer = buf;
  s.connect(playCtx.destination);
  s.start();
  playing = s;
}
