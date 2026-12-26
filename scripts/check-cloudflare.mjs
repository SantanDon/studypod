import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, truncate, readdir, realpath, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker, { PREVIEW_API, PREVIEW_WORKER, forward, routes } from '../cloudflare/worker.mjs';
import { build, pack, limit, temporaryLimit } from './prepare-cloudflare.mjs';
import { captureClientSource, clientReceipt, recordClientBuild, verifyClientBuild } from './cloudflare-client.mjs';

const site = 'https://preview.example';
const req = (path, headers = {}, method = 'GET') => new Request(site + path, { method, headers });
const deny = () => assert.fail('Unexpected network access');

test('a guest does not wake the API, but either session cookie and real bearers still get verified', async () => {
  const profile = '/api/user/profile';
  const authorization = 'Bearer COOKIE_SESSION';
  for (const cookie of ['', 'theme=dark; prefaccessToken=1']) {
    const guest = await forward(req(profile, { authorization, cookie }), PREVIEW_API, deny);
    assert.equal(guest.status, 401);
    assert.equal(guest.headers.get('x-studypod-session'), 'absent');
    assert.match(guest.headers.get('cache-control'), /no-store/);
  }
  for (const headers of [
    { authorization, cookie: 'theme=dark; refreshToken=test' },
    { authorization, cookie: 'accessToken=test' },
    { authorization: 'Bearer example' },
  ]) {
    const verified = await forward(req(profile, headers), PREVIEW_API, () => new Response('verified'));
    assert.equal(await verified.text(), 'verified');
    assert.equal(verified.headers.get('x-studypod-session'), null);
  }
  const crossSite = req(profile, { authorization, origin: 'https://other.example' });
  assert.equal((await forward(crossSite, PREVIEW_API, deny)).status, 403);
});

test('upgrade document links without forwarding insecure sign-in requests', async () => {
  const env = { RUNTIMES: {}, ASSETS: { fetch: deny } };
  for (const path of ['/', '/notebook/42?tab=studio', '/api/auth/me']) {
    const r = await worker.fetch(new Request('http://preview.example' + path), env);
    assert.equal(r.status, 308);
    assert.equal(r.headers.get('location'), site + path);
  }
  const signIn = new Request('http://preview.example/api/auth/login', { method: 'POST' });
  assert.equal((await worker.fetch(signIn, env)).status, 403);
});

test('HTTPS deep links use the shell, with real 404s for missing media', async () => {
  const env = { RUNTIMES: {}, ASSETS: { fetch: async ref =>
    new URL(ref.url ?? ref).pathname === '/' ? new Response('web') : new Response(null, { status: 404 })
  } };
  const r = await worker.fetch(req('/notebook/42'), env);
  assert.equal(await r.text(), 'web');
  assert.equal(await (await worker.fetch(new Request('http://127.0.0.1:8787/'), env)).text(), 'web');
  assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal((await worker.fetch(req('/assets/missing.wasm'), env)).status, 404);
  assert.equal((await worker.fetch(req('/missing.wav'), env)).status, 404);
});

test('preview cannot send credentials to an unapproved backend', async () => {
  for (const origin of [undefined, site, PREVIEW_API + '.example']) {
    assert.equal((await forward(req('/api/auth/me'), origin, deny)).status, 503);
  }
});

test('rejects cross-site requests and ambiguous browser writes', async () => {
  for (const headers of [{ origin: 'https://other.example' }, { cookie: 'demo=1' },
    { origin: site, 'sec-fetch-site': 'cross-site' }, { origin: 'null' }]) {
    assert.equal((await forward(req('/api/auth/login', headers, 'POST'), PREVIEW_API, deny)).status, 403);
  }
});

test('same-origin sessions, ranges and sign-in responses are private', async () => {
  const r = await forward(req('/api/podcasts/1?stream=1', {
    origin: site, range: 'bytes=50-', cookie: 'demo=1', 'x-forwarded-host': 'other.example'
  }), PREVIEW_API, (url, init) => {
    assert.equal(url, PREVIEW_API + '/api/podcasts/1?stream=1');
    assert.equal(init.headers.get('cookie'), 'demo=1');
    assert.equal(init.headers.get('range'), 'bytes=50-');
    assert.equal(init.headers.has('x-forwarded-host'), false);
    assert.equal(init.redirect, 'manual');
    return new Response('ok', { status: 206, headers: {
      'set-cookie': 'test=demo; Secure; HttpOnly', 'access-control-allow-origin': '*'
    } });
  });
  assert.equal(r.status, 206);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.match(r.headers.get('cache-control'), /no-store/);
});

test('rejects off-site API redirects and upstream HTML, rewrites internal redirects', async () => {
  const send = location => () => Response.redirect(location);
  const request = req('/api/me');
  assert.equal((await forward(request, PREVIEW_API, send('https://other.example/'))).status, 502);
  assert.equal((await forward(request, PREVIEW_API, send(PREVIEW_API + '/api/next'))).headers.get('location'), site + '/api/next');
  assert.equal((await forward(request, PREVIEW_API, () => new Response('sleep', { headers: {
    'Content-Type': 'text/html'
  } }))).status, 502);
});

test('MCP accepts non-browser bearer clients and YouTube uses the protected transcript route', async () => {
  await forward(req('/mcp', { authorization: 'Bearer demo' }, 'POST'), PREVIEW_API, (url, init) => {
    assert.equal(init.headers.get('authorization'), 'Bearer demo');
    return new Response('ok');
  });
  assert.equal((await forward(req('/api/youtube-edge?videoId=x'), PREVIEW_API, deny)).status, 400);
  const recovered = await forward(req('/api/youtube-edge?videoId=I8t4ZL7ZL64&language=en'), PREVIEW_API, url => {
    assert.equal(new URL(url).pathname, '/api/youtube/youtube-transcript');
    assert.equal(new URL(url).searchParams.get('url'), 'https://www.youtube.com/watch?v=I8t4ZL7ZL64');
    return new Response('ok');
  });
  assert.equal(recovered.headers.get('x-studypod-transcript-route'), 'shared');
  const partial = await forward(req('/api/youtube/youtube-transcript', {
    'x-studypod-transcript-route': 'separate',
  }), PREVIEW_API, (_url, init) => {
    assert.equal(init.headers.has('x-studypod-transcript-route'), false);
    return new Response('{}', { status: 206 });
  });
  assert.equal(partial.headers.get('x-studypod-transcript-route'), 'shared');
});

test('reserved prefixes never fall through to SPA and missing audio fails closed', async () => {
  const env = { RUNTIMES: {}, ASSETS: { fetch: () => new Response('web', { headers: { 'content-type': 'text/html' } }) } };
  for (const prefix of routes) {
    for (const path of [prefix, prefix + '/test']) assert.equal((await worker.fetch(req(path), env)).status, 503);
  }
  assert.equal(await (await worker.fetch(req('/notebook/42'), env)).text(), 'web');
  env.RUNTIMES['/sound.wasm'] = [{ path: '/chunk', size: 4 }];
  assert.equal((await worker.fetch(req('/sound.wasm'), env)).status, 503);
  assert.equal((await worker.fetch(req('/sound.wasm', {}, 'POST'), env)).status, 405);
});

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'studypod-pack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'input');
  await mkdir(input);
  return [input, join(dir, 'output')];
}

const workerHost = 'fixture.synthetic.workers.dev';
const apiHost = 'fixture-api.onrender.com';
const previewHost = PREVIEW_WORKER + '.synthetic.workers.dev';
const productionArgs = ['--production', workerHost, apiHost];

test('production requires a complete canonical, non-preview hostname pair before writing', async t => {
  const [dir] = await setup(t);
  for (const args of [
    ['--production'], ['--production', workerHost], ['--production', apiHost, workerHost],
    ['--prod', workerHost, apiHost], [...productionArgs, '--temporary'], ['--temporary', ...productionArgs],
  ]) await assert.rejects(build(args, dir), /Usage|hostnames/);
  for (const host of [
    previewHost, 'other-preview.synthetic.workers.dev', 'alias--fixture.synthetic.workers.dev',
    'fixture.workers.dev', 'extra.' + workerHost, '-bad.synthetic.workers.dev', 'x'.repeat(64) + '.synthetic.workers.dev',
    'https://' + workerHost, workerHost + ':443', workerHost + '.', workerHost + '.example', workerHost.toUpperCase(),
  ]) await assert.rejects(build(['--production', host, apiHost], dir), /hostnames/);
  for (const host of [
    new URL(PREVIEW_API).hostname, 'other-preview.onrender.com', 'https://' + apiHost,
    'sub.' + apiHost, 'other@' + apiHost, apiHost + '.example', apiHost + '/api', apiHost + '?a', apiHost + '#tag',
    apiHost + ':443', ' ' + apiHost, 'bad-.onrender.com', 'x'.repeat(64) + '.onrender.com',
  ]) await assert.rejects(build(['--production', workerHost, host], dir), /hostnames/);
  assert.deepEqual(await readdir(dir), []);
});

// A disposable detached HEAD and untracked source exercise the real candidate
// inventory without creating commits or touching the caller's repository.
async function sourceFixture(root) {
  await mkdir(join(root, '.git/refs'), { recursive: true });
  await mkdir(join(root, '.git/objects'));
  await writeFile(join(root, '.git/HEAD'), 'a'.repeat(40) + '\n');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/entry.js'), 'document.title = import.meta.env.VITE_API_URL || "/api"');
}

async function webFixture(t) {
  const [dir] = await setup(t);
  await sourceFixture(dir);
  await mkdir(join(dir, 'dist'));
  await writeFile(join(dir, 'dist/index.html'), '<title>StudyPodLM</title><body><main>Fixture</main></body>');
  await writeFile(join(dir, 'dist/test_view.html'), 'omitted');
  await recordClientBuild(join(dir, 'dist'), true);
  // Windows can expose the temp directory through an 8.3 alias.
  return realpath(dir);
}

test('the Vite receipt reflects the resolved environment of the actual build', async t => {
  const { build: bundle, loadConfigFromFile } = await import('vite');
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, 'vite.config.ts');
  const plugin = config.plugins.find(p => p.name === 'studypod-client-receipt');
  assert.ok(plugin);
  const root = await realpath((await setup(t))[0]);
  await sourceFixture(root);
  await writeFile(join(root, 'index.html'), '<body><script type="module" src="/src/entry.js"></script></body>');
  // Restore the caller's override even if packaging fails.
  const options = { root, plugins: [plugin], configFile: false, publicDir: false, logLevel: 'error' };
  const original = process.env.VITE_API_URL;
  try {
    delete process.env.VITE_API_URL;
    await bundle(options);
    await build(productionArgs, root);
    // The unchanged dist and its original matching receipt belong to source A.
    await writeFile(join(root, 'src/entry.js'), 'document.title = import.meta.env.VITE_API_URL || "/api/b"');
    for (const args of [[], productionArgs]) await assert.rejects(build(args, root), /source or revision/);
    process.env.VITE_API_URL = 'https://other.example/api';
    await bundle(options);
    await assert.rejects(build(productionArgs, root), /Unset VITE_API_URL/);
    assert.doesNotMatch(await readFile(join(root, 'dist', clientReceipt), 'utf8'), /other\.example/);
  } finally {
    if (original === undefined) delete process.env.VITE_API_URL;
    else process.env.VITE_API_URL = original;
  }
});

test('receipt requires a stable build source and matching Git revision', async t => {
  const root = await webFixture(t);
  const dir = join(root, 'dist');
  const original = captureClientSource(root);
  await writeFile(join(root, '.git/HEAD'), 'b'.repeat(40) + '\n');
  assert.equal(captureClientSource(root).sourceFingerprint, original.sourceFingerprint);
  await assert.rejects(build([], root), /source or revision/);
  await assert.rejects(recordClientBuild(dir, true, root, original), /changed during build/);
  await rm(join(root, '.git'), { recursive: true });
  await recordClientBuild(dir, true);
  await assert.rejects(build(productionArgs, root), /source or revision/);
});

test('client manifest rejects missing CSS, replaced binaries and added assets', async t => {
  const root = await webFixture(t);
  const dir = join(root, 'dist');
  await mkdir(join(dir, 'assets'));
  const css = join(dir, 'assets/main.css');
  const binary = join(dir, 'assets/voice.bin');
  await writeFile(css, 'body{}');
  await writeFile(binary, Buffer.from([1, 2]));
  await recordClientBuild(dir, true);
  await build(productionArgs, root);
  await rm(css);
  await assert.rejects(build(productionArgs, root), /Client changed after build/);
  await writeFile(css, 'body{}');
  await writeFile(binary, Buffer.from([2, 1]));
  await assert.rejects(build([], root), /Client changed after build/);
  await writeFile(binary, Buffer.from([1, 2]));
  await writeFile(join(dir, 'extra.ico'), 'extra');
  await assert.rejects(build([], root), /Client changed after build/);
});

test('client manifest verifies shared split WASM bytes, order, lengths and completeness', async t => {
  const root = await webFixture(t);
  const dir = join(root, 'dist');
  const output = join(root, 'staged');
  const bytes = Buffer.alloc(temporaryLimit + 1, 42);
  for (const name of ['audio.wasm', 'copy.wasm']) await writeFile(join(dir, name), bytes);
  await recordClientBuild(dir, true);
  const modules = await pack(dir, output, true);
  const parts = modules['/audio.wasm'];
  await verifyClientBuild(dir, output, modules);
  await assert.rejects(verifyClientBuild(dir, output, { ...modules, '/audio.wasm': [...parts].reverse() }), /split WASM/);
  await assert.rejects(verifyClientBuild(dir, output, { '/copy.wasm': parts }), /Client changed after build/);
  const tail = join(output, parts[1].path);
  await writeFile(tail, Buffer.from([43]));
  await assert.rejects(verifyClientBuild(dir, output, modules), /split WASM/);
  await truncate(tail, 0);
  await assert.rejects(verifyClientBuild(dir, output, modules), /split WASM/);
  await rm(tail);
  await assert.rejects(verifyClientBuild(dir, output, modules), /split WASM/);
});

test('both modes reject an unverified client, an API override and replaced scripts', async t => {
  const root = await webFixture(t);
  const dir = join(root, 'dist');
  const script = join(dir, 'client.js');
  for (const args of [[], productionArgs]) {
    await writeFile(script, 'fetch("/api/user/profile")');
    await rm(join(dir, clientReceipt));
    await assert.rejects(build(args, root), /Missing or unreadable client receipt/);
    await recordClientBuild(dir, false);
    await assert.rejects(build(args, root), /Unset VITE_API_URL/);
    await recordClientBuild(dir, true);
    await build(args, root);
    await writeFile(script, 'fetch("https://other.example/api")');
    await assert.rejects(build(args, root), /Client changed after build/);
  }
});

test('production and preview rebuild independently and keep Worker code out of public assets', async t => {
  const root = await webFixture(t);
  const preview = join(root, '.cloudflare');
  const production = join(root, '.cloudflare-production.local');
  const config = async dir => JSON.parse(await readFile(join(dir, 'wrangler.json'), 'utf8'));
  await build([], root);
  const original = await config(preview);
  assert.equal(original.name, PREVIEW_WORKER);
  assert.equal(original.main, '../cloudflare/entry.mjs');
  assert.equal(original.vars.API_ORIGIN, PREVIEW_API);
  assert.equal(original.assets.directory, './assets');
  assert.ok(Array.isArray(original.assets.run_worker_first));
  const warning = await readFile(join(preview, 'assets/index.html'), 'utf8');
  assert.match(warning, /Test accounts and sample files only/);
  assert.match(warning, /role="region" aria-label="Preview environment"/);
  await build(productionArgs, root);
  const pinned = await config(production);
  assert.equal(pinned.name, 'fixture');
  assert.equal(pinned.main, './bundle/entry.mjs');
  assert.equal(pinned.preview_urls, false);
  assert.equal(pinned.assets.run_worker_first, true);
  assert.deepEqual(pinned.vars, { WORKER_ORIGIN: 'https://' + workerHost, API_ORIGIN: 'https://' + apiHost, RUNTIMES: {} });
  const assets = join(production, pinned.assets.directory);
  assert.deepEqual((await readdir(assets)).sort(), ['_headers', 'index.html']);
  assert.equal(await readFile(join(assets, 'index.html'), 'utf8'), await readFile(join(root, 'dist/index.html'), 'utf8'));
  assert.deepEqual(await config(preview), original);
  await build(['--temporary'], root);
  assert.deepEqual(await config(production), pinned);
  await build(productionArgs, root);
  assert.equal(await readFile(join(preview, 'assets/index.html'), 'utf8'), warning);
  await writeFile(join(root, 'dist/index.html'), warning);
  await assert.rejects(build(productionArgs, root), /preview document/);
  assert.deepEqual(await config(production), pinned);
});

test('generated production entry refuses cross-wiring before any asset or API access', async t => {
  const root = await webFixture(t);
  const dir = join(root, '.cloudflare-production.local');
  await build(productionArgs, root);
  const config = JSON.parse(await readFile(join(dir, 'wrangler.json'), 'utf8'));
  const send = t.mock.method(globalThis, 'fetch', () => new Response('verified'));
  const assets = t.mock.fn(() => new Response('asset'));
  const { default: production } = await import(pathToFileURL(join(dir, config.main)).href);
  const env = { ...config.vars, ASSETS: { fetch: assets } };
  const origin = 'https://' + workerHost;
  const other = 'https://other.synthetic.workers.dev';
  const request = (base, path) => new Request(base + path, { headers: { cookie: 'fixture=yes' } });
  for (const [base, overrides] of [
    ['https://' + previewHost, {}], [other, { WORKER_ORIGIN: other }], [origin + ':444', {}],
    ['http://' + workerHost, {}], [origin, { WORKER_ORIGIN: undefined }], [origin, { API_ORIGIN: undefined }],
    [origin, { API_ORIGIN: PREVIEW_API }], [origin, { API_ORIGIN: 'https://other.onrender.com' }],
  ]) {
    for (const path of ['/', '/api/auth/me', '/oauth/start', '/assets/app.js']) {
      assert.equal((await production.fetch(request(base, path), { ...env, ...overrides })).status, 503);
    }
  }
  for (const base of [origin, origin + '.']) {
    assert.equal((await worker.fetch(request(base, '/api/auth/me'), { ...env, API_ORIGIN: PREVIEW_API })).status, 503);
  }
  assert.equal((await worker.fetch(request('https://' + previewHost, '/api/auth/me'), env)).status, 503);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(assets.mock.callCount(), 0);
  assert.equal((await production.fetch(request(origin, '/api/auth/me?x=1'), env)).status, 200);
  assert.equal(send.mock.callCount(), 1);
  const [target, options] = send.mock.calls[0].arguments;
  assert.equal(target, 'https://' + apiHost + '/api/auth/me?x=1');
  assert.equal(options.headers.get('cookie'), 'fixture=yes');
  assert.equal(await (await production.fetch(request(origin, '/'), env)).text(), 'asset');
  assert.equal(assets.mock.callCount(), 1);
});

test('splits, deduplicates and exactly restores oversized modules, excluding source maps', async t => {
  const [input, output] = await setup(t);
  const bytes = Buffer.alloc(limit + 1, 23);
  bytes[limit] = 42;
  for (const name of ['one.wasm', 'two.wasm']) await writeFile(join(input, name), bytes);
  await writeFile(join(input, 'one.js.map'), 'example');
  const modules = await pack(input, output);
  assert.deepEqual(modules['/one.wasm'], modules['/two.wasm']);
  assert.deepEqual(await readdir(output), ['runtime']);
  assert.equal((await readdir(join(output, 'runtime'))).length, 2);
  const chunks = await Promise.all(modules['/one.wasm'].map(part => {
    assert.ok(part.size <= limit);
    return readFile(join(output, part.path));
  }));
  assert.ok(Buffer.concat(chunks).equals(bytes));
});

test('honors the lower per-file limit on temporary Cloudflare accounts', async t => {
  const [input, output] = await setup(t);
  const bytes = Buffer.alloc(temporaryLimit + 1, 42);
  await writeFile(join(input, 'audio.wasm'), bytes);
  const modules = await pack(input, output, true);
  assert.deepEqual(modules['/audio.wasm'].map(part => part.size), [temporaryLimit, 1]);
});

test('rejects private files and oversize non-module assets', async t => {
  const [input, output] = await setup(t);
  await writeFile(join(input, '.env'), 'fixture');
  await assert.rejects(pack(input, output), /private/);
  await rm(join(input, '.env'));
  await writeFile(join(input, 'huge.pdf'), '');
  await truncate(join(input, 'huge.pdf'), limit + 1);
  await assert.rejects(pack(input, output), /exceeds/);
});
