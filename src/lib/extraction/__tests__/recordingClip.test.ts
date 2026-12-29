import { describe, expect, it } from 'vitest';
import { pastedCaptions } from '../pastedCaptions';
import { alignRecordingCaptions, clipStartSeconds } from '../recordingClip';

describe('local clip timing', () => {
  it.each([
    ['', 0], [' 0:00 ', 0], ['00:00:00', 0], ['60:00', 3600],
    ['1:00:59', 3659], ['16:39:59', 59999], ['999:59', 59999],
  ] as const)('parses "%s" as %i seconds', (value, seconds) => {
    expect(clipStartSeconds(value)).toBe(seconds);
  });

  it.each(['2', '-1:00', '1:2', '1:60', '0:75:12', '0:00.5', '16:40:00', '1000:00', '1:23x'])(
    'rejects "%s"', value => expect(clipStartSeconds(value)).toBeNull(),
  );

  it('shifts each cue once across an hour boundary, preserving spoken times and partial coverage', () => {
    const words = '[0:00] Meet at [1:23] today\n[0:04] Later';
    expect(alignRecordingCaptions(words, 0)).toBe(words);
    const preview = alignRecordingCaptions(words, 3598);
    expect(preview).toBe('[59:58] Meet at [1:23] today\n[1:00:02] Later');
    const { metadata } = pastedCaptions(preview, 'I8t4ZL7ZL64');
    expect(metadata.transcriptSegments?.map(cue => cue.offset)).toEqual([3598000, 3602000]);
    expect(metadata.transcriptStatus).toBe('partial');
  });

  it('leaves untimed speech alone and rejects cues beyond the saved range', () => {
    expect(alignRecordingCaptions('Untimed words', 500)).toBe('Untimed words');
    expect(() => alignRecordingCaptions('[0:02] Too late', 59998)).toThrow(/ends by/);
  });
});
