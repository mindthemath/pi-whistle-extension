import { createRequire } from 'node:module';
import { join } from 'node:path';
import { compileFunction } from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';
import { loadAssets } from './whistle.mjs';
import { SAMPLE_RATE } from './recorder.mjs';

const { dir, maxSeconds, keywords = '' } = workerData;
const maxBytes = maxSeconds * SAMPLE_RATE * 4;
const [glue, wasmBinary, weights] = await loadAssets(dir);
const filename = join(dir, 'needle.cjs');
const module = { exports: {} };
compileFunction(glue.toString('utf8'), ['module', 'exports', 'require', '__filename', '__dirname'], { filename })(
  module, module.exports, createRequire(filename), filename, dir,
);
const engine = await module.exports({ wasmBinary });
const modelPtr = engine._malloc(weights.length);
if (!modelPtr) throw new Error('Whistle could not allocate model memory');
engine.HEAPU8.set(weights, modelPtr);
if (engine._needle_load(modelPtr, BigInt(weights.length)) < 0 || !(engine._needle_models() & 2)) {
  throw new Error('Needle could not load Whistle');
}
const outSize = 1 << 20;
const out = engine._malloc(outSize);
if (!out) throw new Error('Whistle could not allocate an output buffer');

// The pinned Needle C API accepts newline-separated UTF-8 keyword phrases.
let keywordsPtr = 0;
if (keywords) {
  const bytes = new TextEncoder().encode(keywords + '\0');
  keywordsPtr = engine._malloc(bytes.length);
  if (!keywordsPtr) throw new Error('Whistle could not allocate vocabulary hints');
  engine.HEAPU8.set(bytes, keywordsPtr);
}

const clean = (value) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, ' ').trim()
  : '';
const WINDOW = 30 * SAMPLE_RATE;
const FRAME = Math.round(0.02 * SAMPLE_RATE);

function decode(ptr, samples, preview) {
  engine.HEAPU8[out] = 0;
  const rc = preview
    ? engine._needle_stream_transcribe_process(ptr, samples, 0, keywordsPtr, out, outSize)
    : engine._needle_transcribe(ptr, samples, 0, keywordsPtr, 0, out, outSize);
  if (rc < 0) throw new Error('Whistle transcription failed');
  return JSON.parse(engine.UTF8ToString(out, outSize));
}

function clipText(ptr, samples) {
  const parts = [];
  for (let start = 0; start < samples;) {
    let end = Math.min(start + WINDOW, samples);
    if (end < samples) {
      // Like Whistle Bench, split long clips at the quietest 20 ms near the boundary.
      const audio = new Float32Array(engine.HEAPU8.buffer, ptr, samples);
      let quietest = Infinity;
      const latestCut = Math.min(end - FRAME / 2, samples - SAMPLE_RATE / 2);
      for (let i = end - 2 * SAMPLE_RATE; i + FRAME / 2 <= latestCut; i += FRAME / 2) {
        let energy = 0;
        for (let j = i; j < i + FRAME; j++) energy += audio[j] ** 2;
        // Prefer the later cut on ties so a silent frame doesn't shorten the window by 2 s.
        if (energy <= quietest) {
          quietest = energy;
          end = i + FRAME / 2;
        }
      }
    }
    const text = clean(decode(ptr + start * 4, end - start, false).text);
    if (text) parts.push(text);
    start = end;
  }
  return parts.join(' ');
}

let committed = '';
let previewFailed = false;
parentPort.on('message', ({ pcm, preview }) => {
  if (preview && previewFailed) return;
  let ptr = 0;
  try {
    if (pcm.byteLength % 4 || pcm.byteLength > maxBytes) throw new Error('Invalid PCM length');
    ptr = engine._malloc(pcm.byteLength);
    if (!ptr) throw new Error('Whistle could not allocate an audio buffer');
    engine.HEAPU8.set(pcm, ptr);
    const samples = pcm.byteLength / 4;
    if (preview) {
      const result = decode(ptr, samples, true);
      const text = clean(result.text);
      if (text) committed = committed ? `${committed} ${text}` : text;
      parentPort.postMessage({ preview: true, text: committed, pending: clean(result.pending) });
    } else {
      parentPort.postMessage({ text: clipText(ptr, samples) });
    }
  } catch (err) {
    if (preview) previewFailed = true; // A preview failure must not prevent clip decoding.
    else parentPort.postMessage({ error: err.message });
  } finally {
    if (ptr) engine._free(ptr);
  }
});
