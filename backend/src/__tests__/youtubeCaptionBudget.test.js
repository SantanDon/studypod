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
    metadata: expect.objectContaining({ title, transcriptLineCount: 0 }),
    extractionWarning: expect.stringContaining('no transcript'),
  }));
  await request;
  expect(vi.getTimerCount()).toBe(0);
}

describe('free YouTube caption deadline', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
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
