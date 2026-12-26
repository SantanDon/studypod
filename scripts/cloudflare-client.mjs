import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { captureSharedCandidate, sameSharedCandidate } from '../e2e/shared-release-candidate.mjs';

// Detect accidental mix-ups without storing API overrides or source paths.
// The receipt is local build evidence, not a signature.
export const clientReceipt = 'studypod-client-build.json';
export const omitClientAsset = file => file.endsWith('.map') ||
  [clientReceipt, 'test_view.html', 'API_HEADLESS.md', 'sitemap.xml'].includes(file);

export function captureClientSource(root) {
  // Source archives (e.g. Docker builds) can run Vite but cannot certify a release.
  if (!existsSync(join(root, '.git'))) return null;
  const { head, sourceFingerprint } = captureSharedCandidate(root);
  return { head, sourceFingerprint };
}

async function hashFile(file, hash) {
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return size;
}

// Hash logical files in stable path order. On the staged side, reconstruct each
// split WASM stream using the exact paths and order served by the Worker.
async function manifestDigest(dir, modules) {
  const files = new Set();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in web build');
    if (!entry.isFile()) continue;
    const file = relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (modules || !omitClientAsset(file)) files.add(file);
  }
  if (!files.has('index.html')) throw new Error('Missing client document');
  const manifest = new Map();
  const usedParts = new Set();
  for (const [route, parts] of Object.entries(modules ?? {})) {
    if (!route.startsWith('/') || !route.endsWith('.wasm') || files.has(route.slice(1)) ||
        !Array.isArray(parts) || !parts.length) throw new Error('Invalid split WASM entry');
    const hash = createHash('sha256');
    let size = 0;
    for (const part of parts) {
      const file = part.path.slice(1);
      if (!/^\/runtime\/[a-f0-9]{64}-\d+\.bin$/.test(part.path) || !files.has(file) ||
          await hashFile(join(dir, file), hash) !== part.size) throw new Error('Missing or invalid split WASM part');
      usedParts.add(file);
      size += part.size;
    }
    const digest = hash.digest('hex');
    if (parts.some((part, i) => part.path !== '/runtime/' + digest + '-' + i + '.bin')) {
      throw new Error('Changed or reordered split WASM bytes');
    }
    manifest.set(route.slice(1), [size, digest]);
  }
  for (const file of files) {
    if (usedParts.has(file)) continue; // identical WASM modules may share parts
    const hash = createHash('sha256');
    const size = await hashFile(join(dir, file), hash);
    manifest.set(file, [size, hash.digest('hex')]);
  }
  return createHash('sha256').update(JSON.stringify([...manifest.keys()].sort().map(file =>
    [file, ...manifest.get(file)]))).digest('hex');
}

export async function recordClientBuild(dir, sameOrigin, root = dirname(dir), started = captureClientSource(root)) {
  const digest = await manifestDigest(dir);
  const source = captureClientSource(root);
  if ((source || started) && !sameSharedCandidate(started, source)) {
    throw new Error('Client source or revision changed during build. Rebuild from a stable checkout.');
  }
  await writeFile(join(dir, clientReceipt), JSON.stringify({ sameOrigin, source, digest }) + '\n');
}

export async function verifyClientBuild(input, assets, modules = {}, root = dirname(input)) {
  let receipt;
  try {
    receipt = JSON.parse(await readFile(join(input, clientReceipt), 'utf8'));
  } catch {
    throw new Error('Missing or unreadable client receipt. Run npm run build before packaging.');
  }
  if (receipt?.sameOrigin !== true) {
    throw new Error('Cloudflare needs a same-origin build. Unset VITE_API_URL and rebuild.');
  }
  if (receipt.digest !== await manifestDigest(assets, modules)) {
    throw new Error('Client changed after build. Rebuild from the reviewed revision.');
  }
  if (!sameSharedCandidate(receipt.source, captureClientSource(root))) {
    throw new Error('Client receipt does not match current source or revision. Rebuild from the reviewed checkout.');
  }
}
