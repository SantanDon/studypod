import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, truncate, readdir, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker, { PREVIEW_API, forward, routes } from '../cloudflare/worker.mjs';
import { pack, limit, temporaryLimit } from './prepare-cloudflare.mjs';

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
