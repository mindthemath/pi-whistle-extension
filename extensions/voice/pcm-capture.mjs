import { spawn } from 'node:child_process';

const SAMPLE_RATE = 16000;
export const MAX_SECONDS = 15;
const MAX_BYTES = MAX_SECONDS * SAMPLE_RATE * 4;
const MIN_BYTES = Math.floor(0.25 * SAMPLE_RATE) * 4;

export function recordPcm(inputArgs, onAudio = () => {}, onChunk = () => {}) {
  const child = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', ...inputArgs,
    '-vn', '-t', String(MAX_SECONDS), '-ac', '1', '-ar', String(SAMPLE_RATE),
    '-f', 'f32le', '-flush_packets', '1', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  let size = 0;
  let stderr = '';
  let stopping = false;
  let cancelled = false;
  let hardStop;
  function stop(discard = false) {
    cancelled ||= discard;
    if (stopping || child.exitCode !== null || child.signalCode !== null) return;
    stopping = true;
    child.kill('SIGINT');
    hardStop = setTimeout(() => child.kill('SIGKILL'), 750);
    hardStop.unref();
  }
  const limit = setTimeout(() => stop(), MAX_SECONDS * 1000);
  limit.unref();
  child.stdout.on('data', (data) => {
    if (cancelled || size >= MAX_BYTES) return;
    const chunk = data.subarray(0, MAX_BYTES - size);
    const first = !size;
    chunks.push(chunk);
    size += chunk.length;
    if (first) onAudio();
    onChunk(chunk);
  });
  child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000); });
  const done = new Promise((resolve, reject) => {
    child.on('error', (err) => reject(err.code === 'ENOENT' ? new Error('ffmpeg was not found on PATH') : err));
    child.once('close', (code) => {
      clearTimeout(limit);
      clearTimeout(hardStop);
      if (cancelled) return resolve(null);
      if (code !== 0 && (!stopping || !size)) {
        const detail = stderr.replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, ' ').trim();
        return reject(new Error(detail || 'Could not capture microphone audio. Check macOS microphone permission and input.'));
      }
      if (size < MIN_BYTES) return resolve(null);
      // Copy to an exactly sized, transferable buffer. No audio file is created.
      const pcm = new Uint8Array(size - (size % 4));
      let offset = 0;
      for (const chunk of chunks) {
        const part = chunk.subarray(0, pcm.length - offset);
        pcm.set(part, offset);
        offset += part.length;
      }
      resolve(pcm);
    });
  });
  return { done, stop };
}

export function recordMicrophone(onAudio, onChunk) {
  const input = process.env.PI_VOICE_AUDIO_DEVICE || 'default';
  return recordPcm(['-f', 'avfoundation', '-i', `none:${input}`], onAudio, onChunk);
}
