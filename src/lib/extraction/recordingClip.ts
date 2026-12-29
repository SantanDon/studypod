// Saved captions use [minutes:ss] with up to three minute digits.
export const clipEndLimit = 1_000 * 60;

export function clipStartSeconds(value: string): number | null {
  const time = value.trim();
  if (!time) return 0;
  const match = time.match(/^(?:(\d{1,2}):([0-5]\d)|(\d{1,3})):([0-5]\d)$/);
  if (!match) return null;
  const [, hours, minutes, totalMinutes, seconds] = match;
  const start = Number(hours || 0) * 3600 + Number(minutes ?? totalMinutes) * 60 + Number(seconds);
  return start < clipEndLimit ? start : null;
}

export function clipTime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const prefix = hours ? hours + ':' + String(minutes).padStart(2, '0') : minutes;
  return prefix + ':' + String(seconds % 60).padStart(2, '0');
}

// Whisper emits one bracketed cue per line or falls back to untimed prose.
// Never attach the clip start to words that lack a cue.
export function alignRecordingCaptions(words: string, start: number) {
  if (!start) return words;
  return words.replace(/^\[(\d{1,3}):([0-5]\d)\](?=\s)/gm, (_, minutes, seconds) => {
    const position = start + Number(minutes) * 60 + Number(seconds);
    if (position >= clipEndLimit) throw new Error('Choose a clip that ends by 16:40:00.');
    return '[' + clipTime(position) + ']';
  });
}
