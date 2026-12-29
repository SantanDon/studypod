import { afterEach, describe, expect, it, vi } from 'vitest';
import { podcastApi, type PodcastRecord } from '@/services/podcastApiService';
import { StudioApiError } from '@/services/studioApiService';

afterEach(() => {
 vi.unstubAllGlobals();
 vi.useRealTimers();
});

const id = 'c7d105df-7012-49e2-95bf-2eb93bc41e03';
const notebookId = 'notebook-1';
const pathname = (url: string) => new URL(url, 'http://localhost').pathname;

async function digest(blob: Blob) {
 const bytes = await blob.arrayBuffer();
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function response(body: unknown, status = 200) {
 return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('podcastApi save completion reconciliation', () => {
 it('returns the exact matching saved record when completion errors after commit', async () => {
  const blob = new Blob([new Uint8Array(44)], { type: 'audio/wav' });
  const audioHash = await digest(blob);
  const record = { id, notebook_id: notebookId, title: 'Recovered', created_at: '2026-11-01T00:00:00.000Z', audio_blob_id: id, script: {}, source_ids: [], persistence: 'account', audio_sha256: audioHash, byte_length: blob.size } as PodcastRecord;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
   const url = String(input); calls.push({ url, init });
   if (url.endsWith('/uploads') && init?.method === 'POST') return Promise.resolve(response({ uploadId: 'upload-1', chunkSize: 1024 * 1024, chunkCount: 1 }));
   if (url.endsWith('/chunks/0')) return Promise.resolve(response({ received: true, index: 0 }));
   if (pathname(url) === `/api/notebooks/${notebookId}/studio/podcasts` && init?.method === 'POST') return Promise.resolve(response({ error: 'response lost after commit' }, 500));
   if (pathname(url) === `/api/notebooks/${notebookId}/studio/podcasts/${id}` && !init?.method) return Promise.resolve(response({ podcast: record }));
   throw new Error(`Unexpected request: ${init?.method || 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  await expect(podcastApi(notebookId).save({ id, title: 'Recovered', blob, script: {} as PodcastRecord['script'], sourceIds: [] })).resolves.toEqual(record);
  expect(calls.some(call => call.url.endsWith(`/studio/podcasts/${id}`))).toBe(true);
  const startBody = JSON.parse(String(calls.find(call => call.url.endsWith('/uploads'))?.init?.body));
  expect(startBody.metadata.id).toBe(id);
  expect(calls.filter(call => call.url.endsWith('/uploads'))).toHaveLength(1);
  const completionBodies = calls.filter(call => call.url.endsWith('/studio/podcasts') && call.init?.method === 'POST').map(call => JSON.parse(String(call.init?.body)));
  expect(completionBodies).toHaveLength(3);
  expect(completionBodies.every(body => body.uploadId === 'upload-1')).toBe(true);
 });

 it('rejects reconciliation when the exact ID has different audio metadata', async () => {
  const blob = new Blob([new Uint8Array(44)], { type: 'audio/wav' });
  const wrongRecord = { id, notebook_id: notebookId, title: 'Different', created_at: '2026-11-01T00:00:00.000Z', audio_blob_id: id, script: {}, source_ids: [], persistence: 'account', audio_sha256: '0'.repeat(64), byte_length: blob.size } as PodcastRecord;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
   const url = String(input);
   if (url.endsWith('/uploads') && init?.method === 'POST') return Promise.resolve(response({ uploadId: 'upload-1', chunkSize: 1024 * 1024, chunkCount: 1 }));
   if (url.endsWith('/chunks/0')) return Promise.resolve(response({ received: true, index: 0 }));
   if (pathname(url) === `/api/notebooks/${notebookId}/studio/podcasts` && init?.method === 'POST') return Promise.resolve(response({ error: 'response lost after commit' }, 500));
   if (pathname(url) === `/api/notebooks/${notebookId}/studio/podcasts/${id}` && !init?.method) return Promise.resolve(response({ podcast: wrongRecord }));
   throw new Error(`Unexpected request: ${init?.method || 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  await expect(podcastApi(notebookId).save({ id, title: 'Original', blob, script: {} as PodcastRecord['script'], sourceIds: [] })).rejects.toMatchObject<Partial<StudioApiError>>({ code: 'PODCAST_INVALID_TRANSFER', status: 422 });
 });
});

describe('verified beginning of a saved recording', () => {
 const MiB = 1024 * 1024;
 async function setup(mode: 'normal' | 'legacy' | 'unsupported' | 'badChunk' | 'badTag' | 'badIndex' | 'badTail' = 'normal') {
  const bytes = new Uint8Array(4 * MiB);
  bytes.fill(37, 44, MiB);
  bytes.fill(73, MiB, 2 * MiB);
  const header = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF'));
  bytes.set(new TextEncoder().encode('WAVEfmt '), 8);
  bytes.set(new TextEncoder().encode('data'), 36);
  for (const [offset, value] of [[4, bytes.length - 8], [16, 16], [24, 24000], [28, 48000], [40, bytes.length - 44]]) {
   header.setUint32(offset, value, true);
  }
  for (const [offset, value] of [[20, mode === 'unsupported' ? 3 : 1], [22, 1], [32, 2], [34, 16]]) {
   header.setUint16(offset, value, true);
  }
  const expected = {id, notebook_id: notebookId, byte_length: bytes.length, audio_sha256: await digest(new Blob([bytes]))};
  const onBeginning = vi.fn<(blob: Blob, seconds: number) => void>();
  const requested: number[] = [];
  let release!: () => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
   if (String(input).endsWith('/' + id)) return response({podcast:expected});
   const index = Number(String(input).split('/').pop());
   requested.push(index);
   if (index >= 2) await tail;
   const chunk = bytes.slice(index * MiB, (index + 1) * MiB);
   const headers = new Headers();
   if (mode !== 'legacy') {
    headers.set('ETag', mode === 'badTag' ? '"wrong"' : '"' + expected.audio_sha256 + '"');
    headers.set('X-StudyPod-Chunk-SHA256', await digest(new Blob([chunk])));
    headers.set('X-StudyPod-Chunk-Index', String(mode === 'badIndex' ? index + 1 : index));
   }
   if ((mode === 'badChunk' && index === 1) || (mode === 'badTail' && index === 3)) chunk[100]++;
   return new Response(chunk, { headers });
  }));
  return {expected, onBeginning, release, requested};
 }

 it('offers only verified whole frames before the tail arrives, then returns the unchanged full recording', async () => {
  const {expected, onBeginning, release, requested} = await setup();
  const download = podcastApi(notebookId).audio(id, {expected, onBeginning});
  try {
   await vi.waitFor(() => expect(onBeginning).toHaveBeenCalledOnce());
   const [blob, seconds] = onBeginning.mock.calls[0];
   const prefix = new DataView(await blob.arrayBuffer());
   expect(seconds).toBe(43);
   expect(blob.type).toBe('audio/wav');
   expect(blob.size).toBe(2 * MiB);
   expect(prefix.getUint32(4, true)).toBe(blob.size - 8);
   expect(prefix.getUint32(40, true)).toBe(blob.size - 44);
   expect(prefix.getUint8(44)).toBe(37);
   expect(prefix.getUint8(MiB)).toBe(73);
  } finally { release(); }
  expect(await digest(await download)).toBe(expected.audio_sha256);
  expect(requested).toEqual([0, 1, 2, 3]);
  expect(onBeginning).toHaveBeenCalledOnce();
 });

 it.each(['badChunk', 'badTag', 'badIndex'] as const)('rejects %s before allowing any playback', async mode => {
  const {expected, onBeginning, release} = await setup(mode);
  try {
   await expect(podcastApi(notebookId).audio(id, {expected, onBeginning})).rejects.toMatchObject({code:'PODCAST_INVALID_TRANSFER'});
   expect(onBeginning).not.toHaveBeenCalled();
  } finally { release(); }
 });

 it.each(['legacy', 'unsupported'] as const)('uses the complete recording only for %s', async mode => {
  const {expected, onBeginning, release} = await setup(mode);
  release();
  const audio = await podcastApi(notebookId).audio(id, {expected, onBeginning});
  expect(await digest(audio)).toBe(expected.audio_sha256);
  expect(onBeginning).not.toHaveBeenCalled();
 });

 it('rejects a changed history entry before requesting any chunks', async () => {
  const {expected, onBeginning, requested} = await setup();
  await expect(podcastApi(notebookId).audio(id, {expected:{...expected, audio_sha256:'0'.repeat(64)}, onBeginning}))
   .rejects.toMatchObject({code:'PODCAST_INVALID_TRANSFER'});
  expect(requested).toHaveLength(0);
  expect(onBeginning).not.toHaveBeenCalled();
 });

 it('still rejects a corrupted tail after offering the beginning', async () => {
  const {expected, onBeginning, release} = await setup('badTail');
  const download = podcastApi(notebookId).audio(id, {expected, onBeginning});
  try { await vi.waitFor(() => expect(onBeginning).toHaveBeenCalledOnce()); }
  finally { release(); }
  await expect(download).rejects.toMatchObject({code:'PODCAST_INVALID_TRANSFER'});
 });
});

describe('podcastApi audio download', () => {
 it('downloads at most three chunks concurrently and restores their original order', async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 44);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  const expectedHash = await digest(new Blob([bytes]));
  const completionOrder: number[] = [];
  let active = 0;
  let maxActive = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
   const url = String(input);
   const path = pathname(url);
   if (path.endsWith(`/studio/podcasts/${id}`)) return response({ podcast: { id, byte_length: bytes.length, audio_sha256: expectedHash } });
   const match = path.match(/\/audio\/chunks\/(\d+)$/);
   if (!match) throw new Error(`Unexpected request: ${url}`);
   const index = Number(match[1]);
   active++;
   maxActive = Math.max(maxActive, active);
   await new Promise(resolve => setTimeout(resolve, [15, 8, 1][index] ?? 0));
   active--;
   completionOrder.push(index);
   const start = index * 1024 * 1024;
   const chunk = bytes.slice(start, Math.min(start + 1024 * 1024, bytes.length));
   return new Response(chunk, { headers: { 'Content-Length': String(chunk.length) } });
  });
  vi.stubGlobal('fetch', fetchMock);

  const onProgress = vi.fn();
  const downloaded = await podcastApi(notebookId).audio(id, {onProgress});
  const increments = completionOrder.map(index => index === 2 ? 44 : 1024 * 1024);
  expect(onProgress.mock.calls).toEqual([[0, bytes.length], ...increments.map((_, index) => [increments.slice(0, index + 1).reduce((sum, n) => sum + n, 0), bytes.length])]);
  expect(maxActive).toBe(3);
  expect(completionOrder).not.toEqual([0, 1, 2]);
  expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
 });

 it('cancels every active request without retries or a partial player', async () => {
  const controller = new AbortController();
  const active: AbortSignal[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
   if (!String(input).includes('/chunks/')) return response({ podcast: { id, byte_length: 6 * 1024 * 1024, audio_sha256: 'a'.repeat(64) } });
   active.push(init!.signal!);
   if (active.length === 3) controller.abort();
   return new Promise<Response>(() => {});
  });
  vi.stubGlobal('fetch', fetchMock);
  const onProgress = vi.fn();
  await expect(podcastApi(notebookId).audio(id, {signal: controller.signal, onProgress})).rejects.toMatchObject({ name: 'AbortError' });
  expect(active).toHaveLength(3);
  expect(active.every(signal => signal.aborted)).toBe(true);
  expect(onProgress.mock.calls).toEqual([[0, 6 * 1024 * 1024]]);
  await expect(podcastApi(notebookId).audio(id, {signal: controller.signal})).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).toHaveBeenCalledTimes(4);
 });

 it('rejects a chunk whose body length differs from its expected range', async () => {
  const bytes = new Uint8Array(44);
  const audioHash = await digest(new Blob([bytes]));
  const fetchMock = vi.fn((input: RequestInfo | URL): Promise<Response> => {
   const path = pathname(String(input));
   if (path.endsWith(`/studio/podcasts/${id}`)) return Promise.resolve(response({ podcast: { id, byte_length: 44, audio_sha256: audioHash } }));
   if (path.endsWith('/audio/chunks/0')) return Promise.resolve(new Response(new Uint8Array(43), { headers: { 'Content-Length': '43' } }));
   throw new Error(`Unexpected request: ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  await expect(podcastApi(notebookId).audio(id)).rejects.toMatchObject<Partial<StudioApiError>>({ code: 'PODCAST_INVALID_TRANSFER', status: 422 });
 });

 it('aborts in-flight workers and does not queue more chunks after a chunk fails', async () => {
  const length = 3 * 1024 * 1024 + 44;
  const requestedChunks: number[] = [];
  let abortedWorkers = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
   const path = pathname(String(input));
   if (path.endsWith(`/studio/podcasts/${id}`)) return Promise.resolve(response({ podcast: { id, byte_length: length, audio_sha256: 'a'.repeat(64) } }));
   const match = path.match(/\/audio\/chunks\/(\d+)$/);
   if (!match) throw new Error(`Unexpected request: ${String(input)}`);
   const index = Number(match[1]);
   requestedChunks.push(index);
   if (index === 0) return Promise.resolve(new Response(new Uint8Array(1), { headers: { 'Content-Length': '1' } }));
   return new Promise((_, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) { abortedWorkers++; reject(new DOMException('Aborted', 'AbortError')); return; }
    signal?.addEventListener('abort', () => { abortedWorkers++; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
   });
  });
  vi.stubGlobal('fetch', fetchMock);

  await expect(podcastApi(notebookId).audio(id)).rejects.toMatchObject<Partial<StudioApiError>>({ code: 'PODCAST_INVALID_TRANSFER', status: 422 });
  expect(requestedChunks).toEqual([0, 1, 2]);
  expect(abortedWorkers).toBe(2);
 });

 it('aborts a stalled multi-request download at its overall deadline with a useful error', async () => {
  vi.useFakeTimers();
  const scheduleTimer = globalThis.setTimeout.bind(globalThis);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
   scheduleTimer(handler, timeout === 15 * 60_000 ? 1 : timeout, ...args)) as typeof setTimeout);
  const length = 44;
  let chunkAborted = false;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
   const path = pathname(String(input));
   if (path.endsWith(`/studio/podcasts/${id}`)) return Promise.resolve(response({ podcast: { id, byte_length: length, audio_sha256: 'a'.repeat(64) } }));
   if (path.endsWith('/audio/chunks/0')) return new Promise((_, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) { chunkAborted = true; reject(new DOMException('Aborted', 'AbortError')); return; }
    signal?.addEventListener('abort', () => { chunkAborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
   });
   throw new Error(`Unexpected request: ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const download = podcastApi(notebookId).audio(id).then(value => ({ value }), error => ({ error }));
  await vi.advanceTimersByTimeAsync(2);
  const outcome = await download;
  expect('error' in outcome ? outcome.error : undefined).toMatchObject<Partial<StudioApiError>>({ code: 'PODCAST_DOWNLOAD_TIMEOUT', status: 408, message: 'Audio took too long to load. Please try again.' });
  expect(chunkAborted).toBe(true);
 });
});
