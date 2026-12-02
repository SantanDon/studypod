const TIMECODE = /^(?:\[((?:\d{1,4}:)?\d{1,4}:[0-5]\d(?:[.,]\d{1,3})?)\]|((?:\d{1,4}:)?\d{1,4}:[0-5]\d(?:[.,]\d{1,3})?))(?:\s+(.*)|$)/;

export function parseManualYouTubeTranscript(content) {
  let pendingOffset;
  return content.split(/\r?\n/).flatMap((line, lineIndex) => {
    const trimmed = line.trim();
    const match = TIMECODE.exec(trimmed);
    if (match) {
      const [position, fraction = ''] = (match[1] || match[2]).split(/[.,]/);
      const parts = position.split(':').map(Number);
      const offset = parts.reduce((seconds, part) => seconds * 60 + part, 0) * 1000
        + Number(fraction.padEnd(3, '0'));
      pendingOffset = undefined;
      if (parts.length === 3 && parts[1] > 59) return [];
      const text = match[3]?.trim();
      if (text) return [{ text, offset, lineIndex }];
      pendingOffset = offset;
      return [];
    }
    const offset = pendingOffset;
    pendingOffset = undefined;
    return trimmed && offset !== undefined ? [{ text: trimmed, offset, lineIndex }] : [];
  });
}
