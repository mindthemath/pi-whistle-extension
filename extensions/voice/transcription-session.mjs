import { Worker } from 'node:worker_threads';
import { DEFAULT_SECONDS, SAMPLE_RATE } from './recorder.mjs';

const PREVIEW_BYTES = SAMPLE_RATE * 4; // 1 s of mono float32 PCM, as in Whistle Bench.

export function startTranscription(dir, signal, onPreview, maxSeconds = DEFAULT_SECONDS, keywords = '') {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { dir, maxSeconds, keywords } });
  let ended = false;
  let finalSent = false;
  let chunk = new Uint8Array(PREVIEW_BYTES);
  let used = 0;
  let resolve, reject;
  const result = new Promise((yes, no) => { resolve = yes; reject = no; });
  // Startup can fail while we're still recording and before finish is awaited.
  void result.catch(() => {});
  const abort = () => settle(signal.reason);
  const graceSeconds = Math.max(20, Math.ceil(maxSeconds / 5));
  const timeout = setTimeout(() => settle(new Error('Whistle transcription timed out')), (maxSeconds + graceSeconds) * 1000);
  timeout.unref();

  function settle(error, text) {
    if (ended) return;
    ended = true;
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    void worker.terminate().catch(() => {});
    if (error) reject(error);
    else resolve(text);
  }
  signal.addEventListener('abort', abort, { once: true });
  worker.on('error', settle);
  worker.on('exit', (code) => settle(new Error(`Whistle worker exited (${code})`)));
  worker.on('message', (message) => {
    if (ended) return;
    if (message.preview) onPreview(message.text, message.pending);
    else if (message.error) settle(new Error(message.error));
    else settle(null, message.text);
  });

  return {
    feed(bytes) {
      if (ended || finalSent) return;
      let offset = 0;
      while (offset < bytes.length) {
        const count = Math.min(PREVIEW_BYTES - used, bytes.length - offset);
        chunk.set(bytes.subarray(offset, offset + count), used);
        offset += count;
        used += count;
        if (used === PREVIEW_BYTES) {
          worker.postMessage({ pcm: chunk, preview: true }, [chunk.buffer]);
          chunk = new Uint8Array(PREVIEW_BYTES);
          used = 0;
        }
      }
    },
    finish(pcm) {
      if (!ended && !finalSent) {
        finalSent = true;
        worker.postMessage({ pcm }, [pcm.buffer]);
      }
      return result;
    },
  };
}
