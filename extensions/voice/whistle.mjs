import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ENGINE = '2ae11323dc000f5e70c49f7403efa6af12ba9e67';
const MODEL = 'b358ddadd89b7a713b5aa131f23032d3cca1b251';
const HF = 'https://huggingface.co/Cactus-Compute';
const ASSETS = [
  ['needle.cjs', `${HF}/needle3/resolve/${ENGINE}/wasm/needle.js`, 63072,
    '964681b2a5ec3c4db2f06e45a5b60c8981a7d4ab4cac16ef6bf5b1988657a5f1'],
  ['needle.wasm', `${HF}/needle3/resolve/${ENGINE}/wasm/needle.wasm`, 923348,
    'c43f48e11f302087250d1e406024956781cd2f02595a5e343b3d7ddd5ef707fa'],
  ['whistle.cact', `${HF}/whistle/resolve/${MODEL}/whistle.cact`, 16919407,
    'b6e02f048568ac5d01a2042556c658061e699acbc0aa2a1439f52f3d461dffeb'],
];

function verify(bytes, [name, , size, sha]) {
  if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== sha) {
    throw new Error(`Checksum mismatch for ${name}`);
  }
  return bytes;
}

export async function loadAssets(dir) {
  try {
    return await Promise.all(ASSETS.map(async (asset) => verify(await readFile(join(dir, asset[0])), asset)));
  } catch (err) {
    throw new Error('Whistle assets are missing or invalid. Run /voice setup.', { cause: err });
  }
}

export async function setupAssets(dir, signal) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await Promise.all(ASSETS.map(async (asset) => {
    const [name, url, size] = asset;
    const path = join(dir, name);
    try { verify(await readFile(path), asset); return; } catch { /* fetch pinned copy */ }
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) });
    if (!response.ok || !response.body) throw new Error(`Could not download ${name} (HTTP ${response.status})`);
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > size) throw new Error(`Unexpected download size for ${name}`);
      chunks.push(chunk);
    }
    const bytes = verify(Buffer.concat(chunks, total), asset);
    const partial = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(partial, bytes, { mode: 0o600, flag: 'wx' });
      await rename(partial, path);
    } finally {
      await rm(partial, { force: true });
    }
  }));
}
