import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { showVoiceSettings } from '../extensions/voice/settings.ts';

test('settings validate limits, normalize vocabulary, and toggle context', async () => {
  const settings = { maxSeconds: 60, keywords: '', contextHint: true };
  const choices = [0, 0, 1, 2, 3];
  const inputs = ['0', '120'];
  const warnings = [];
  await showVoiceSettings({
    select: async (_, items) => items[choices.shift()],
    input: async () => inputs.shift(),
    editor: async () => 'Whistle\n Cactus \nWhistle\n\n',
    notify: (message) => warnings.push(message),
  }, settings);
  assert.deepEqual(settings, { maxSeconds: 120, keywords: 'Whistle\nCactus', contextHint: false });
  assert.equal(warnings.length, 1);
});

test('cancelling settings leaves values unchanged', async () => {
  const settings = { maxSeconds: 60, keywords: '', contextHint: true };
  await showVoiceSettings({ select: async () => undefined }, settings);
  assert.deepEqual(settings, { maxSeconds: 60, keywords: '', contextHint: true });
});

const dir = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'), 'cache', 'whistle-2ae1132-b358dda');
test('pinned runtime accepts UTF-8 hints for preview and final decoding', { skip: !existsSync(join(dir, 'needle.wasm')), timeout: 30000 }, async () => {
  const worker = new Worker(new URL('../extensions/voice/worker.mjs', import.meta.url), {
    workerData: { dir, maxSeconds: 1, keywords: 'Whistle\nCafé' },
  });
  let sawPreview = false;
  try {
    const result = new Promise((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', (message) => {
        if (message.error) reject(new Error(message.error));
        else if (message.preview) sawPreview = true;
        else resolve(message);
      });
    });
    worker.postMessage({ pcm: new Uint8Array(16000 * 4), preview: true });
    worker.postMessage({ pcm: new Uint8Array(16000 * 4), preview: false });
    assert.equal(typeof (await result).text, 'string');
    assert.equal(sawPreview, true);
  } finally { await worker.terminate(); }
});
