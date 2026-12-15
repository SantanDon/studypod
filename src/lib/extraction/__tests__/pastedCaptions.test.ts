import { describe, expect, it } from 'vitest';
import { pastedCaptions } from '../pastedCaptions';

describe('reader-supplied YouTube captions', () => {
  it('preserves exact offsets, multiline text and canonical links', () => {
    const result = pastedCaptions('0:02\r\nHello\nworld\n[1:05:02] Later', 'I8t4ZL7ZL64');
    expect(result.metadata.transcriptSegments).toEqual([{ offset: 2000, text: 'Hello world' }, { offset: 3902000, text: 'Later' }]);
    expect(result.url).toBe('https://www.youtube.com/watch?v=I8t4ZL7ZL64');
    expect(result.metadata.transcriptStatus).toBe('partial');
    expect(result.content).toBe('[0:02] Hello world\n[65:02] Later');
  });
  it('does not invent timestamps', () => {
    const result = pastedCaptions('Untimed words', 'a1shYl-4msM');
    expect(result.metadata.timestampedTranscript).toBe(false);
    expect(result.content).toBe('Untimed words');
  });
  it.each(['   ', '0:01', '0:51 later\n0:40 earlier', 'x'.repeat(250001), '0:00 ' + 'x'.repeat(249995), '0:00 x\n'.repeat(5001)])('rejects invalid input %#', input => {
    expect(() => pastedCaptions(input, 'OQ0OOzOwsJY')).toThrow();
  });
});

it('checks the exported video ID and keeps metadata out of evidence', () => {
  const raw = 'YouTube transcript\r\nVideo ID: I8t4ZL7ZL64\r\nLanguage: en\r\nCaptions: authored or unspecified\r\n\r\n[0:13] Hello';
  expect(pastedCaptions(raw, 'I8t4ZL7ZL64').content).toBe('[0:13] Hello');
  expect(() => pastedCaptions(raw, 'OQ0OOzOwsJY')).toThrow(/different video/);
});
