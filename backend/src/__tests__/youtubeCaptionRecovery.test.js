import { describe, expect, it, vi } from 'vitest';
import { buildYouTubeCaptionUrl, recoverYouTubeCaptions } from '../services/youtubeUnderstandingService.js';

const segment = { text: 'Actual spoken lesson content', start: 0, duration: 3 };
const manual = { baseUrl: 'https://www.youtube.com/api/timedtext?v=one&fmt=srv3&name=a%20b~c', languageCode: 'en' };
const automatic = { baseUrl: 'https://www.youtube.com/api/timedtext?v=two', languageCode: 'en', kind: 'asr' };
const json3 = JSON.stringify({ events: [{ segs: [{ utf8: segment.text }] }] });
const srv3 = '<?xml version="1.0"?><timedtext format="3"><body><p t="0">Actual spoken lesson content</p></body></timedtext>';
const xml = '<transcript><text start="0">Actual spoken lesson content</text></transcript>';
const parsers = {
  parseJson: text => JSON.parse(text).events[0].segs[0].utf8 === segment.text ? [segment] : [],
  parseXml: text => [srv3, xml].includes(text) ? [segment] : [],
};

describe('YouTube caption recovery', () => {
  it('replaces the requested format but leaves the original URL and encoding intact for fallback', () => {
    const json = new URL(buildYouTubeCaptionUrl(manual.baseUrl));
    expect(json.searchParams.getAll('fmt')).toEqual(['json3']);
    expect(json.searchParams.get('v')).toBe('one');
    expect(buildYouTubeCaptionUrl(manual.baseUrl, null)).toBe(manual.baseUrl);
  });

  it('recovers XML after malformed JSON instead of abandoning a real caption track', async () => {
    const urls = [];
    const result = await recoverYouTubeCaptions([manual], {
      ...parsers,
      fetchText: async url => { urls.push(url); return url === manual.baseUrl ? srv3 : '{broken'; },
    });
    expect(result).toEqual({ transcript: [segment], track: manual });
    expect(urls).toEqual([buildYouTubeCaptionUrl(manual.baseUrl), manual.baseUrl]);
  });

  it.each([['transcript', xml], ['timedtext', srv3]])('accepts %s XML even on a JSON3 request', async (_, payload) => {
    const fetchText = vi.fn().mockResolvedValue(payload);
    const result = await recoverYouTubeCaptions([manual], { ...parsers, fetchText });
    expect(result.transcript).toEqual([segment]);
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it('rejects HTML paragraphs before they can reach the XML parser', async () => {
    const parseXml = vi.fn(() => [segment]);
    const result = await recoverYouTubeCaptions([manual], {
      ...parsers, parseXml,
      fetchText: async () => '<html><body><p class="notice">Sign in</p></body></html>',
    });
    expect(parseXml).not.toHaveBeenCalled();
    expect(result).toEqual({ transcript: [], track: null });
  });

  it('reads real timestamps from WebVTT, ignoring comments and invalid cues', async () => {
    const result = await recoverYouTubeCaptions([manual], {
      ...parsers,
      fetchText: async () => [
        'WEBVTT', '', 'NOTE', '00:01.000 --> 00:02.000', 'ignore', '',
        '1', '00:07.250 --> 00:09.500 align:start', '<c>Hi</c> &amp; bye', '',
        '00:16.000 --> 00:13.111', 'invalid', '',
        '01:00:01.000 --> 01:00:02.100', 'Two', 'lines',
      ].join('\r\n'),
    });
    expect(result.transcript).toEqual([
      { text: 'Hi & bye', offset: 7250, duration: 2250, timingSource: 'provider' },
      { text: 'Two lines', offset: 3601000, duration: 1100, timingSource: 'provider' },
    ]);
  });

  it('does not request an identical JSON3 URL twice', async () => {
    const fetchText = vi.fn().mockResolvedValue('');
    await recoverYouTubeCaptions([{ baseUrl: buildYouTubeCaptionUrl(manual.baseUrl) }], { ...parsers, fetchText });
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it('tries the next available track after both preferred-track formats are empty', async () => {
    const result = await recoverYouTubeCaptions([automatic, manual], {
      ...parsers,
      fetchText: async url => new URL(url).searchParams.get('v') === 'one' ? '' : json3,
    });
    expect(result).toEqual({ transcript: [segment], track: automatic });
  });

  it('recognizes JSON3 on a native URL after a failed JSON request', async () => {
    const result = await recoverYouTubeCaptions([automatic], {
      ...parsers,
      fetchText: async url => {
        if (new URL(url).searchParams.has('fmt')) throw new Error('upstream unavailable');
        return '\uFEFF  ' + json3;
      },
    });
    expect(result.transcript).toEqual([segment]);
  });

  it('bounds recovery and never substitutes metadata for missing speech', async () => {
    let requests = 0;
    const result = await recoverYouTubeCaptions([manual, automatic, { ...manual, baseUrl: 'https://www.youtube.com/api/timedtext?v=three' }], {
      ...parsers,
      fetchText: async () => { requests += 1; return ''; },
    });
    expect(requests).toBe(4);
    expect(result).toEqual({ transcript: [], track: null });
  });
});
