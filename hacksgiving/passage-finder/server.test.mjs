import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { server } from './server.mjs';

test('HTTP answers cite the exact revision and line returned by the connector', async t => {
  process.env.SPRITES_GITHUB_CONNECTOR = 'test-connector';
  const request = globalThis.fetch;
  const sha = 'a'.repeat(40);
  const guide = await readFile(new URL('./guide.md', import.meta.url), 'utf8');
  const calls = [];
  let available = false;
  let invalidGuideJson = false;
  const warning = t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url);
    assert.equal(path.origin, 'https://api.sprites.dev');
    assert.ok(path.pathname.startsWith('/v1/gateway/github/test-connector/repos/SantanDon/studypod/'));
    if (!available) return new Response(null, { status: 429 });
    if (invalidGuideJson && path.pathname.includes('/contents/')) return new Response('private upstream detail');
    calls.push(path);
    return Response.json(path.pathname.includes('/commits')
      ? [{ sha }]
      : { encoding: 'base64', size: Buffer.byteLength(guide), content: Buffer.from(guide).toString('base64') });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const home = await request(base);
  const page = new JSDOM(await home.text());
  t.after(() => page.window.close());
  const question = page.window.document.querySelector('input[name="q"]');
  assert.equal(question.checkValidity(), true);
  question.value = '   ';
  assert.equal(question.checkValidity(), false, 'blank questions should never request the guide');
  question.value = '  Friday?  ';
  assert.equal(question.checkValidity(), true);
  const scripts = page.window.document.scripts;
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].attributes.length, 0, 'the demo must serve one plain inline script');
  const digest = createHash('sha256').update(scripts[0].textContent).digest('base64');
  const scriptDirectives = home.headers.get('content-security-policy').split(';')
    .map(value => value.trim()).filter(value => /^script-src(?:\s|$)/i.test(value));
  assert.deepEqual(scriptDirectives, [`script-src 'sha256-${digest}'`]);
  const unavailable = await request(base + '/answer?q=Friday');
  assert.equal(unavailable.status, 503);
  assert.equal(await unavailable.text(), '');
  assert.deepEqual(warning.mock.calls[0].arguments, ['[Passage Finder] Revision lookup: Connector HTTP 429']);
  available = true;
  invalidGuideJson = true;
  const invalid = await request(base + '/answer?q=Friday');
  assert.equal(invalid.status, 503);
  assert.equal(await invalid.text(), '');
  assert.deepEqual(warning.mock.calls[1].arguments, ['[Passage Finder] Guide read: Invalid connector JSON']);
  calls.length = 0;
  invalidGuideJson = false;
  const response = await request(base + '/answer?q=Friday');
  assert.equal(response.status, 200);
  const { passage } = await response.json();
  const citation = new URL(passage.url);
  assert.equal(citation.origin, 'https://github.com');
  assert.equal(citation.searchParams.get('plain'), '1');
  assert.equal(citation.pathname, '/SantanDon/studypod/blob/' + sha + '/hacksgiving/passage-finder/guide.md');
  assert.match(citation.hash, /^#L\d+$/);
  assert.equal(passage.quote, guide.split(/\r?\n/)[Number(citation.hash.slice(2)) - 1]);
  assert.equal(passage.heading, 'Friday');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get('ref'), sha);
  const unrelated = await request(base + '/answer?q=weather+on+Friday');
  assert.deepEqual(await unrelated.json(), { passage: null });
  assert.equal((await request(base + '/answer?q=')).status, 400);
  assert.equal((await request(base + '/answer', { method: 'POST' })).status, 405);
});
