import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YoutubeTranscript } from '@danielxceron/youtube-transcript';
import router from '../routes/youtube.js';

vi.mock('../db/database.js', () => ({ dbHelpers: {}, getDatabase: vi.fn() }));
vi.mock('../middleware/auth.js', () => ({ authenticateToken: vi.fn(), requireScope: () => vi.fn() }));
vi.mock('../utils/logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../services/supadataService.js', () => ({ isSupadataConfigured: () => false }));
vi.mock('../services/ytdlpTranscriptService.js', () => ({ isYtDlpFallbackEnabled: () => false }));
vi.mock('@danielxceron/youtube-transcript', () => ({ YoutubeTranscript: { fetchTranscript: vi.fn() } }));

const lookup = router.stack.find(layer => layer.route?.path === '/youtube-transcript').route.stack.at(-1).handle;
const stall = () => new Promise(() => {});
const json = data => ({ ok: true, status: 200, json: async () => data });
const player = () => json({
  videoDetails: { title: 'Player lesson' },
  playabilityStatus: { status: 'OK' },
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=OQ0OOzOwsJY', languageCode: 'en' },
  ] } },
});

const testVideo = 'testData_01';
const testTrack = 'https://www.youtube.com/api/timedtext?v=' + testVideo;
const success = body => ({ ok: true, status: 200, text: async () => body });

async function importFixture({
  details = { videoId: testVideo }, tracks = [testTrack], status = 'OK', captions = () => success(''),
} = {}) {
  const formats = [];
  let players = 0;
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url.includes('/oembed')) return json({ title: 'Sample lesson' });
    if (url.includes('/timedtext')) {
      const format = new URL(url).searchParams.get('fmt');
      formats.push(format);
      return captions(format);
    }
    if (++players > 1) return json({ playabilityStatus: { status: 'UNPLAYABLE' } });
    return json({
      videoDetails: details,
      playabilityStatus: { status },
      captions: { playerCaptionsTracklistRenderer: {
        captionTracks: tracks.map(baseUrl => ({ baseUrl, languageCode: 'en' })),
      } },
    });
  }));
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  await lookup({ query: { url: 'https://youtu.be/' + testVideo } }, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  return { formats, players, body: res.json.mock.calls[0][0], status: res.status.mock.calls[0][0] };
}

async function checkDeadline(fetchImpl, title) {
  vi.stubGlobal('fetch', vi.fn(fetchImpl));
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  const request = lookup({ query: { url: 'https://youtu.be/OQ0OOzOwsJY' } }, res, next);
  await vi.advanceTimersByTimeAsync(19999);
  expect(res.json).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(next).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(206);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
    transcript: [],
    metadata: expect.objectContaining({ title, transcriptLineCount: 0, captionRetryable: false }),
    extractionWarning: expect.stringContaining('no transcript'),
  }));
  await request;
  expect(vi.getTimerCount()).toBe(0);
}

describe('free YouTube caption deadline', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([['false', false], [undefined, false], ['true', true]])('only uses the server caption key with production opt-in %s', async (setting, allowed) => {
    const key = 'synthetic-caption-key-for-tests';
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STUDYPOD_SERVER_PROVIDERS', setting);
    vi.stubEnv('YOUTUBE_INNERTUBE_API_KEY', key);
    const urls = [];
    await checkDeadline(async url => {
      urls.push(new URL(url));
      if (url.includes('/oembed')) return json({ title: 'Lesson' });
      return { ok: true, status: 200, json: stall };
    }, 'Lesson');
    const player = urls.find(url => url.pathname === '/youtubei/v1/player');
    expect(player).toBeDefined();
    expect(player.searchParams.get('key')).toBe(allowed ? key : null);
  });

  it('aborts stalled player bodies and does not launch more retries after expiry', async () => {
    const signals = [];
    await checkDeadline(async (url, { signal }) => {
      if (url.includes('/oembed')) return json({ title: 'Lesson' });
      signals.push(signal);
      return { ok: true, status: 200, json: stall };
    }, 'Lesson');
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
  });

  it('keeps player metadata when both oEmbed and caption text stall', async () => {
    const signals = [];
    await checkDeadline(async (url, { signal }) => {
      if (url.includes('/oembed')) return { ok: true, status: 200, json: stall };
      if (url.includes('/timedtext')) {
        signals.push(signal);
        return { ok: true, status: 200, text: stall };
      }
      return player();
    }, 'Player lesson');
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it('counts native retry delays against the remaining library timeout', async () => {
    YoutubeTranscript.fetchTranscript.mockImplementationOnce(stall);
    await checkDeadline(async url => url.includes('/oembed')
      ? json({ title: 'Lesson' })
      : { ok: false, status: 503 }, 'Lesson');
    expect(YoutubeTranscript.fetchTranscript).toHaveBeenCalledTimes(1);
  });

  it.each(['LOGIN_REQUIRED', 'AGE_CHECK_REQUIRED', 'CONTENT_CHECK_REQUIRED', 'UNPLAYABLE'])('stops at %s and keeps public metadata', async status => {
    const fetchMock = vi.fn(async url => url.includes('/oembed')
      ? json({ title: 'Lesson' })
      : json({ playabilityStatus: { status } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await lookup({ query: { url: 'https://youtu.be/OQ0OOzOwsJY' } }, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(206);
    expect(res.json.mock.calls[0][0].metadata).toMatchObject({ title: 'Lesson', captionRetryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 451])('stops fetching tracks after an HTTP %i denial', async status => {
    const fetchMock = vi.fn(async url => {
      if (url.includes('/oembed')) return json({ title: 'Lesson' });
      if (url.includes('/timedtext')) return { ok: false, status };
      return player();
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await lookup({ query: { url: 'https://youtu.be/OQ0OOzOwsJY' } }, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(206);
    expect(res.json.mock.calls[0][0].metadata.captionRetryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
  });

  it('uses a verified titleless track and preserves exact WebVTT timing and the oEmbed title', async () => {
    const result = await importFixture({
      captions: format => {
        if (format === 'json3') return success('{"events":[]}');
        if (!format) return success('<transcript></transcript>');
        return success('WEBVTT\n\n00:07.250 --> 00:09.500\nSeventeen blue trays.\n');
      },
    });
    expect(result).toMatchObject({ status: 200, formats: ['json3', null, 'vtt'], players: 1 });
    expect(result.body.metadata.title).toBe('Sample lesson');
    expect(result.body.transcript[0]).toMatchObject({
      text: 'Seventeen blue trays.', offset: 7250, duration: 2250, timingSource: 'provider',
    });
  });

  it.each([
    ['missing identity', { details: {} }],
    ['different video', { details: { videoId: 'otherData01' } }],
    ['different caption ID', { tracks: [testTrack.replace(testVideo, 'otherData01')] }],
    ['ambiguous caption ID', { tracks: [testTrack + '&v=otherData01'] }],
    ['untrusted caption host', { tracks: [testTrack.replace('www.youtube.com', 'example.invalid')] }],
    ['restricted playback', { status: 'LOGIN_REQUIRED' }],
  ])('skips titleless tracks with %s', async (_, fixture) => {
    const result = await importFixture(fixture);
    expect(result).toMatchObject({ status: 206, formats: [], body: { transcript: [] } });
    if (fixture.status) expect(result.players).toBe(1);
  });

  it.each([
    ['mismatched video', testTrack.replace(testVideo, 'otherData01')],
    ['duplicate video', testTrack + '&v=' + testVideo],
    ['missing video', testTrack.split('?')[0]],
    ['different host', testTrack.replace('www.youtube.com', 'example.invalid')],
    ['insecure transport', testTrack.replace('https:', 'http:')],
    ['different path', testTrack.replace('/timedtext', '/timedtext-extra')],
  ])('rejects a titled player track with %s before requesting any format', async (_, track) => {
    const result = await importFixture({ details: { title: 'Lesson', videoId: testVideo }, tracks: [track] });
    expect(result).toMatchObject({ status: 206, formats: [], body: { transcript: [] } });
  });

  it('filters each titled player track and never follows caption redirects', async () => {
    const result = await importFixture({
      details: { title: 'Lesson' },
      tracks: [testTrack.replace(testVideo, 'otherData01'), testTrack],
    });
    expect(result.formats).toEqual(['json3', null, 'vtt']);
    const checks = fetch.mock.calls.filter(([url]) => url.includes('/timedtext'));
    for (const [url, init] of checks) {
      expect(new URL(url).searchParams.getAll('v')).toEqual([testVideo]);
      expect(init.redirect).toBe('error');
    }
  });

  it('limits the WebVTT fallback to one request for the entire import', async () => {
    const result = await importFixture({ tracks: [testTrack + '&lang=en', testTrack + '&lang=fr'] });
    expect(result).toMatchObject({ status: 206, formats: ['json3', null, 'vtt', 'json3', null] });
  });

  it('aborts stalled WebVTT within the original deadline', async () => {
    const formats = [];
    let vttSignal;
    await checkDeadline(async (url, { signal }) => {
      if (url.includes('/oembed')) return json({ title: 'Lesson' });
      if (!url.includes('/timedtext')) return player();
      const format = new URL(url).searchParams.get('fmt');
      formats.push(format);
      if (format === 'vtt') {
        vttSignal = signal;
        return { ok: true, status: 200, text: stall };
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
      return success('');
    }, 'Player lesson');
    expect(formats).toEqual(['json3', null, 'vtt']);
    expect(vttSignal.aborted).toBe(true);
    expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
  });

  it.each([
    ['HTML notice', '', success('<html><p>Please sign in</p></html>')],
    ['HTTP failure', '', { ok: false, status: 503 }],
    ['signed format', '&sparams=v%2Cfmt', success('')],
    ['unknown format', '&fmt=unknown', success('')],
  ])('does not negotiate WebVTT after %s', async (_, suffix, response) => {
    const result = await importFixture({ tracks: [testTrack + suffix], captions: () => response });
    expect(result.status).toBe(206);
    expect(result.formats).toHaveLength(2);
    expect(result.formats).not.toContain('vtt');
  });

  it('returns available captions immediately and clears all timers', async () => {
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (url.includes('/oembed')) return json({ title: 'Lesson' });
      if (url.includes('/timedtext')) return {
        ok: true, status: 200,
        text: async () => '<transcript><text start="3" dur="2">Seventeen blue trays.</text></transcript>',
      };
      return player();
    }));
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const request = lookup({ query: { url: 'https://youtu.be/OQ0OOzOwsJY' } }, res, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(res.status).toHaveBeenCalledWith(200);
    await request;
    expect(res.json.mock.calls[0][0].transcript[0].text).toBe('Seventeen blue trays.');
    expect(YoutubeTranscript.fetchTranscript).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
