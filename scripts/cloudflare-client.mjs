import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Detect a stale dist or a client compiled with an API override. Never record
// the override itself. This is an accidental mix-up check, not a signature.
export const clientReceipt = 'studypod-client-build.json';

async function fingerprint(dir) {
  const paths = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && /\.(?:[cm]?js|html)$/i.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/'))
    .filter(file => file !== 'test_view.html')
    .sort();
  if (!paths.includes('index.html')) throw new Error('Missing client document');
  const sha = createHash('sha256');
  for (const file of paths) {
    const content = createHash('sha256').update(await readFile(join(dir, file))).digest('hex');
    sha.update(JSON.stringify([file, content]) + '\n');
  }
  return sha.digest('hex');
}

export async function recordClientBuild(dir, sameOrigin) {
  const digest = await fingerprint(dir);
  await writeFile(join(dir, clientReceipt), JSON.stringify({ sameOrigin, digest }) + '\n');
}

export async function verifyClientBuild(input, assets) {
  let receipt;
  try {
    receipt = JSON.parse(await readFile(join(input, clientReceipt), 'utf8'));
  } catch {
    throw new Error('Missing or unreadable client receipt. Run npm run build before packaging.');
  }
  if (receipt?.sameOrigin !== true) {
    throw new Error('Cloudflare needs a same-origin build. Unset VITE_API_URL and rebuild.');
  }
  if (receipt.digest !== await fingerprint(assets)) {
    throw new Error('Client changed after build. Rebuild from the reviewed revision.');
  }
}
