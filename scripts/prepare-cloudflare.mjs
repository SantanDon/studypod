import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREVIEW_API, PREVIEW_WORKER, productionRoute, routes } from '../cloudflare/worker.mjs';
import { clientReceipt, verifyClientBuild } from './cloudflare-client.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export const limit = 25 * 1024 * 1024;
export const temporaryLimit = 5 * 1024 * 1024;

export async function pack(input, output, temporary = false) {
  const maximum = temporary ? temporaryLimit : limit;
  const step = temporary ? temporaryLimit : 16 * 1024 * 1024;
  const modules = {};
  const entries = await readdir(input, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const file = join(entry.parentPath, entry.name);
    const rel = file.slice(input.length + 1).replaceAll('\\', '/');
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in web build');
    if (!entry.isFile() || rel.endsWith('.map') ||
        [clientReceipt, 'test_view.html', 'API_HEADLESS.md', 'sitemap.xml'].includes(rel)) continue;
    if (rel.split('/').some(x => x.startsWith('.')) ||
        /\.(?:pem|key|env|log|sqlite|db|bak|toml)$/i.test(rel) || /^_(headers|worker|redirects)/.test(rel)) {
      throw new Error('Unexpected private or reserved file in web build: ' + rel);
    }
    const dest = join(output, rel);
    await mkdir(dirname(dest), { recursive: true });
    if ((await lstat(file)).size <= maximum) {
      await copyFile(file, dest);
      continue;
    }
    if (!rel.endsWith('.wasm')) throw new Error('Asset exceeds ' + maximum / 1024 / 1024 + ' MiB: ' + rel);
    const bytes = await readFile(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const parts = [];
    await mkdir(join(output, 'runtime'), { recursive: true });
    for (let start = 0; start < bytes.length; start += step) {
      const part = bytes.subarray(start, start + step);
      const path = '/runtime/' + digest + '-' + parts.length + '.bin';
      await writeFile(join(output, path), part);
      parts.push({ path, size: part.length });
    }
    modules['/' + rel] = parts;
  }
  return modules;
}

export async function build(args = [], root = projectRoot) {
  const [mode, workerHost, apiHost] = args;
  const temporary = args.length === 1 && mode === '--temporary';
  const production = args.length === 3 && mode === '--production'
    ? productionRoute(workerHost, apiHost) : null;
  if (args.length && !temporary && !production) {
    throw new Error('Usage: prepare-cloudflare.mjs [--temporary | --production <worker-host> <api-host>]');
  }
  const output = join(root, production ? '.cloudflare-production.local' : '.cloudflare');
  const next = join(root, production ? '.cloudflare-production-next.local' : '.cloudflare-next');
  const marker = production ? 'studypod-production-generated-v1' : 'studypod-generated-v1';
  const input = join(root, 'dist');
  if ((await lstat(input)).isSymbolicLink()) throw new Error('Expected local dist directory');
  await readFile(join(input, 'index.html'));
  for (const dir of [next, output]) {
    const existing = await lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!existing) continue;
    if (existing.isSymbolicLink() || await realpath(dir) !== dir ||
        (await readFile(join(dir, '.generated'), 'utf8')) !== marker) {
      throw new Error('Refusing to replace unmanaged directory ' + dir);
    }
  }
  await rm(next, { recursive: true, force: true });
  await mkdir(next);
  await writeFile(join(next, '.generated'), marker);
  // Move the production entry, pinned route, Worker source and assets together.
  // Worker modules are outside the public asset directory in both modes.
  const bundle = production ? join(next, 'bundle') : next;
  const assets = join(bundle, 'assets');
  const modules = await pack(input, assets, temporary);
  const page = join(assets, 'index.html');
  const html = await readFile(page, 'utf8');
  if (!html.includes('<body>')) throw new Error('Missing document body');
  if (production && (html.includes('Test accounts and sample files only.') || html.includes('StudyPod · Preview'))) {
    throw new Error('Refusing to package a preview document for production');
  }
  await verifyClientBuild(input, assets);
  if (production) {
    await copyFile(join(projectRoot, 'cloudflare/worker.mjs'), join(bundle, 'worker.mjs'));
    await writeFile(join(bundle, 'entry.mjs'),
      "import { createProductionWorker } from './worker.mjs';\n" +
      'export default createProductionWorker(' + JSON.stringify(workerHost) + ', ' + JSON.stringify(apiHost) + ');\n');
  } else {
    await writeFile(page, html.replace('<body>', `<body>
    <style>
  body:has([data-notebook-view]) { display:flex; flex-direction:column; height:100dvh }
  body:has([data-notebook-view]) > #root { flex:1; min-height:0 }
  #root > div:has([data-notebook-view]), [data-notebook-view] { height:100% }
</style>
<div role="note" style="padding:.32rem .5rem;text-align:center;color:#f5f3ff;background:#302b51;font:500 12px/1.45 system-ui">
      <strong>Preview</strong> · Test accounts and sample files only.
    </div>`).replace('<title>StudyPodLM</title>', '<title>StudyPod · Preview</title>')
      .replace('type="image/png" href="/logo.png"', 'href="/favicon.ico"'));
  }
  await copyFile(join(projectRoot, 'cloudflare/_headers'), join(assets, '_headers'));
  const config = {
    name: production ? production.name : PREVIEW_WORKER,
    main: production ? './bundle/entry.mjs' : '../cloudflare/entry.mjs',
    compatibility_date: '2026-06-01',
    workers_dev: true,
    observability: { enabled: false },
    ...(production && { preview_urls: false }),
    vars: production
      ? { WORKER_ORIGIN: production.workerOrigin, API_ORIGIN: production.apiOrigin, RUNTIMES: modules }
      : { API_ORIGIN: PREVIEW_API, RUNTIMES: modules },
    assets: {
      directory: production ? './bundle/assets' : './assets', binding: 'ASSETS',
      // Production checks the pinned host before every asset. Preview keeps
      // its existing direct asset delivery to reduce Worker requests.
      run_worker_first: production ? true : ['/', '/index', '/index.html', ...routes.flatMap(p => [p, p + '/*']), ...Object.keys(modules)]
    }
  };
  await writeFile(join(next, 'wrangler.json'), JSON.stringify(config, null, 2) + '\n');
  // Wrangler stores its own dev state alongside the config. Never remove that directory.
  await mkdir(output, { recursive: true });
  await writeFile(join(output, '.generated'), marker);
  const current = join(output, production ? 'bundle' : 'assets');
  const staged = production ? bundle : assets;
  const previous = join(next, 'previous');
  const old = await lstat(current).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (old && (!old.isDirectory() || old.isSymbolicLink())) throw new Error('Unexpected assets directory');
  if (old) await rename(current, previous);
  try {
    await rename(staged, current);
    await rename(join(next, 'wrangler.json'), join(output, 'wrangler.json'));
  } catch (error) {
    if (old) {
      if (await lstat(current).catch(() => null)) await rename(current, staged);
      await rename(previous, current);
    }
    throw error;
  }
  await rm(next, { recursive: true, force: true });
  console.log('Prepared ' + (production ? 'production' : 'preview') + ' with ' + Object.keys(modules).length + ' split module paths');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build(process.argv.slice(2));
