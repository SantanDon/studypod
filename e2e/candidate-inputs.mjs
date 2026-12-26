import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const digest = value => createHash('sha256').update(value).digest('hex');
// Pin exceptional inputs by exact name. Do not include entire vendor trees,
// arbitrary plaintext or YAML, or generated deployment directories.
const namedInputs = new Set([
  'cloudflare/_headers', 'render.yaml', 'vercel.json', '.vercelignore', 'Dockerfile', '.dockerignore',
  '.github/workflows/quality.yml', 'postcss.config.js', 'tailwind.config.ts',
  'vendor/domutils-compat/index.js', 'vendor/domutils-compat/package.json',
  'public/favicon.ico', 'public/robots.txt', 'backend/python/requirements-chatterbox.txt',
]);

// Apply the same private-file and artifact exclusions to both release inventories.
export function isSafeCandidatePath(path) {
  if (typeof path !== 'string' || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) return false;
  return !/(?:^|\/)(?:node_modules|uploads|\.ai-bridge|\.cache|\.git|dist|coverage|test-results|playwright-report|blob-report|\.env[^/]*|credentials?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?)(?:\/|$)|\.private\./i.test(path);
}

export function candidateInputPaths(paths) {
  return [...new Set(paths.filter(path => {
    if (!isSafeCandidatePath(path)) return false;
    if (namedInputs.has(path)) return true;
    if (/^(?:api\/.*\.[cm]?[jt]sx?|backend\/python\/.*\.py)$/i.test(path)) return true;
    if (path.startsWith('cloudflare/')) {
      return !path.includes('/.') && /\.[cm]?[jt]s$/.test(path);
    }
    const scope = /^(?:src\/|public\/|e2e\/|scripts\/|backend\/(?:src|scripts)\/|(?:backend\/)?package(?:-lock)?\.json$|index\.html$|(?:vite|vitest|eslint|playwright)\.config\.[^/]+$|tsconfig[^/]*\.json$)/.test(path);
    return scope && /\.(?:[cm]?[jt]sx?|json|css|html|svg|png|jpe?g|webp|woff2?|sql|ps1)$/.test(path);
  }))].sort();
}

// Supplying an inventory permits bounded filesystem-contract tests without
// importing the runtime runner or launching servers/providers/browsers.
export async function sourceFingerprint(root, inventory) {
  const paths = inventory ?? execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, windowsHide: true }).toString().split('\0');
  const files = [];
  for (const path of candidateInputPaths(paths)) {
    try { files.push({ path, sha256: digest(await readFile(resolve(root, path))) }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; files.push({ path, absent: true }); }
  }
  return { sha256: digest(JSON.stringify(files)), files };
}
