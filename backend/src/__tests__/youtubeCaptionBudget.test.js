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
