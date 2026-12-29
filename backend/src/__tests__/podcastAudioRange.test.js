// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import jwt from 'jsonwebtoken';

vi.mock('../db/database.js', () => ({
  dbHelpers: { getUserById: async () => ({ id: 'owner' }) }, getDatabase: vi.fn(),
}));
const { createPodcastRouter } = await import('../routes/podcasts.js');
const bytes = Buffer.from('0123456789');
const hash = createHash('sha256').update(bytes).digest('hex');
const etag = `"${hash}"`;
const chunkRead = vi.fn(async () => ({bytes, hash, chunkHash: hash}));
const audio = vi.fn(async (_book, _user, _id, selectRange) => {
  const range = selectRange?.(bytes.length, hash);
  const body = range?.unsatisfied ? Buffer.alloc(0) : range ? bytes.subarray(range.start, range.end + 1) : bytes;
  return { bytes: body, hash, size: bytes.length, range };
});
const missing = () => Object.assign(new Error('Not found'), { code: 'PODCAST_NOT_FOUND' });
const assertOwner = async (book, user) => {
  if (book !== 'book' || user !== 'owner') throw missing();
};
let server, authorization;

beforeAll(async () => {
  const secret = randomBytes(48).toString('hex');
  vi.stubEnv('JWT_SECRET', secret);
  authorization = 'Bearer ' + jwt.sign({ userId: 'owner' }, secret, { algorithm: 'HS256' });
  const app = express();
  app.use(createPodcastRouter({ assertOwner }, { audio, read: chunkRead }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise(resolve => server.close(resolve));
});

function read(range, headers = {}, method = 'GET', book = 'book', suffix = '') {
  return new Promise((resolve, reject) => {
    request({
      host: '127.0.0.1', port: server.address().port, method,
      path: '/' + book + '/studio/podcasts/episode/audio' + suffix,
      headers: { authorization, range, connection: 'close', ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject).end();
  });
}

describe('authorized WAV audio over HTTP', () => {
  it('reveals a verified chunk and its identity only after session and ownership checks', async () => {
    const chunk = (book, headers = {}) => read('bytes=0-', headers, 'GET', book, '/chunks/0');
    for (const result of [await chunk('book', {authorization: ''}), await chunk('other')]) {
      expect([401, 404]).toContain(result.status);
      expect(result.headers).not.toHaveProperty('x-studypod-chunk-sha256');
      expect(result.headers).not.toHaveProperty('x-studypod-chunk-index');
    }
    expect(chunkRead).not.toHaveBeenCalled();
    expect(await chunk('book')).toMatchObject({
      status: 200, body: bytes.toString(), headers: {
        etag, 'x-studypod-chunk-sha256': hash, 'x-studypod-chunk-index': '0',
        'access-control-expose-headers': 'ETag, X-StudyPod-Chunk-SHA256, X-StudyPod-Chunk-Index',
        'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      },
    });
    expect(chunkRead).toHaveBeenCalledWith('book', 'owner', 'episode', '0');
    chunkRead.mockResolvedValueOnce({bytes, hash});
    const legacy = await chunk('book');
    expect(legacy.headers).not.toHaveProperty('x-studypod-chunk-sha256');
    expect(legacy.headers).not.toHaveProperty('x-studypod-chunk-index');
  });

  it.each([
    ['bytes=1-4', '1-4', '1234'],
    ['BYTES=0002-02', '2-2', '2'],
    ['bytes=7-', '7-9', '789'],
    ['bytes=-3', '7-9', '789'],
    ['bytes=8-99999999999999999999', '8-9', '89'],
    ['bytes=-99999999999999999999', '0-9', '0123456789'],
  ])('returns the requested bytes for %s', async (range, bounds, body) => {
    expect(await read(range)).toMatchObject({
      status: 206, body, headers: {
        'content-range': 'bytes ' + bounds + '/10', 'content-length': String(body.length),
        'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff', etag,
      },
    });
  });

  it.each(['bytes=-0', 'bytes=10-', 'bytes=999999999999999999999-'])('rejects unsatisfiable %s', async range => {
    expect(await read(range)).toMatchObject({
      status: 416, body: '', headers: { 'content-range': 'bytes */10', 'content-length': '0', etag },
    });
  });

  it.each(['items=0-1', 'bytes=-', 'bytes=bad', 'bytes=3-1', 'bytes=0-1,5-7', 'bytes=1-2,'])('ignores %s', async range => {
    const response = await read(range);
    expect(response).toMatchObject({ status: 200, body: bytes.toString(), headers: { 'content-length': '10' } });
    expect(response.headers).not.toHaveProperty('content-range');
  });

  it('requires an exact strong tag for If-Range and honors conditional GET first', async () => {
    expect(await read('bytes=0-0', { 'if-range': etag })).toMatchObject({ status: 206, body: '0' });
    for (const value of ['W/' + etag, '"other"', 'Wed, 21 Oct 2015 07:28:00 GMT']) {
      expect(await read('bytes=10-', { 'if-range': value })).toMatchObject({ status: 200, body: bytes.toString() });
    }
    expect(await read('bytes=10-', { 'if-none-match': etag })).toMatchObject({ status: 304, body: '' });
  });

  it('ignores Range on HEAD and preserves the full length', async () => {
    const response = await read('bytes=2-4', {}, 'HEAD');
    expect(response).toMatchObject({ status: 200, body: '', headers: { 'content-length': '10', 'accept-ranges': 'bytes', etag } });
    expect(response.headers).not.toHaveProperty('content-range');
  });

  it('checks ownership and validates audio before revealing a size or returning bytes', async () => {
    audio.mockClear();
    const denied = await read('bytes=10-', {}, 'GET', 'other');
    expect(denied.status).toBe(404);
    expect(denied.headers).not.toHaveProperty('content-range');
    expect(audio).not.toHaveBeenCalled();
    audio.mockRejectedValueOnce(missing());
    const invalid = await read('bytes=0-1');
    expect(invalid.status).toBe(404);
    expect(invalid.headers).not.toHaveProperty('content-range');
    expect(audio).toHaveBeenCalledWith('book', 'owner', 'episode', expect.any(Function));
  });
});
