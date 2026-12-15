import type { TranscriptItem, YoutubeTranscriptResult } from './youtubeExtractor';

function transcriptHeader(raw: string) {
  return raw.match(/^\uFEFF?YouTube transcript\r?\nVideo ID: ([\w-]{11})\r?\nLanguage: [^\r\n]*\r?\nCaptions: [^\r\n]*(?:\r?\n|$)/i);
}

export function transcriptVideoId(raw: string) {
  return transcriptHeader(raw)?.[1];
}

// YouTube copies timestamps on separate lines or inline. Never invent missing times.
export function pastedCaptions(raw: string, videoId: string, title?: string): YoutubeTranscriptResult {
  if (raw.length > 250_000) throw new Error('Paste up to 250,000 characters at a time.');
  const header = transcriptHeader(raw);
  if (header) {
    if (header[1] !== videoId) throw new Error('This transcript belongs to a different video. Check the YouTube link.');
    raw = raw.slice(header[0].length);
  }
  const segments: TranscriptItem[] = [];
  const lines: string[] = [];
  let cue: TranscriptItem | undefined;
  for (const row of raw.split(/\r?\n/)) {
    const line = row.trim();
    if (!line) continue;
    const match = line.match(/^\[?(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)\]?(?:\s+|$)(.*)$/);
    if (match) {
      const [, hours, minutes, seconds, text] = match;
      const offset = (Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
      if ((hours && Number(minutes) >= 60) || (cue && offset < cue.offset)) {
        throw new Error('Check that timestamps are in order and use minutes:seconds or hours:minutes:seconds.');
      }
      cue = { offset, text };
      segments.push(cue);
    } else if (cue) {
      cue.text = (cue.text + ' ' + line).trim();
    } else {
      lines.push(line);
    }
  }
  const timed = segments.filter(item => item.text);
  if (timed.length > 5000) throw new Error('This transcript exceeds 5,000 timestamps.');
  for (const item of timed) {
    const seconds = item.offset / 1000;
    lines.push('[' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '] ' + item.text);
  }
  if (!lines.length) throw new Error('Paste the spoken words along with any timestamps.');
  const content = lines.join('\n');
  if (content.length > 250_000) throw new Error('Shorten the transcript to 250,000 characters including timestamps.');
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  return {
    title: title || 'YouTube transcript · ' + videoId,
    url, content,
    description: 'Transcript supplied by the reader',
    metadata: {
      videoId, canonicalUrl: url, transcriptProvider: 'user', extractedBy: 'paste',
      transcriptMode: 'manual', transcriptStatus: 'partial', transcriptSegments: timed,
      timestampedTranscript: timed.length > 0, transcriptLineCount: lines.length,
      providerCapabilities: { seekableCitations: !!timed.length, timestampedSegments: !!timed.length },
    },
  };
}
