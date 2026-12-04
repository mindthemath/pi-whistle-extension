import { createRequire } from 'node:module';
import { join } from 'node:path';
import { compileFunction } from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';
import { loadAssets } from './whistle.mjs';

const [glue, wasmBinary, weights] = await loadAssets(workerData);
const filename = join(workerData, 'needle.cjs');
const module = { exports: {} };
compileFunction(glue.toString('utf8'), ['module', 'exports', 'require', '__filename', '__dirname'], { filename })(
  module, module.exports, createRequire(filename), filename, workerData,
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

const clean = (value) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, ' ').trim()
  : '';
let committed = '';
let previewFailed = false;
parentPort.on('message', ({ pcm, preview }) => {
  if (preview && previewFailed) return;
  let ptr = 0;
  try {
    if (pcm.byteLength % 4 || pcm.byteLength > 15 * 16000 * 4) throw new Error('Invalid PCM length');
    ptr = engine._malloc(pcm.byteLength);
    if (!ptr) throw new Error('Whistle could not allocate an audio buffer');
    engine.HEAPU8.set(pcm, ptr);
    engine.HEAPU8[out] = 0;
    // The preview uses Whistle's streaming API, just like the bench. Decode the
    // full clip on release so the inserted text uses all available context.
    const rc = preview
      ? engine._needle_stream_transcribe_process(ptr, pcm.byteLength / 4, 0, 0, out, outSize)
      : engine._needle_transcribe(ptr, pcm.byteLength / 4, 0, 0, 0, out, outSize);
    if (rc < 0) throw new Error('Whistle transcription failed');
    const result = JSON.parse(engine.UTF8ToString(out, outSize));
    const text = clean(result.text);
    if (preview) {
      if (text) committed = committed ? `${committed} ${text}` : text;
      parentPort.postMessage({ preview: true, text: committed, pending: clean(result.pending) });
    } else {
      parentPort.postMessage({ text });
    }
  } catch (err) {
    if (preview) previewFailed = true; // A preview failure must not prevent clip decoding.
    else parentPort.postMessage({ error: err.message });
  } finally {
    if (ptr) engine._free(ptr);
  }
});
