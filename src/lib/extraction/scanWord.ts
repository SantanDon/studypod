// OCR tokens can include punctuation. Match literal text and avoid
// selecting fragments inside longer words, including accented words.
export function scanWordPosition(text: string, word: string, from = 0): number {
  if (!word) return -1;
  const letter = /[\p{L}\p{M}\p{N}]/u;
  const characters = Array.from(word);
  let first = -1;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (letter.test(characters[0]) && /[\p{L}\p{M}\p{N}]$/u.test(text.slice(0, at))) continue;
    if (letter.test(characters[characters.length - 1]) && /^[\p{L}\p{M}\p{N}]/u.test(text.slice(at + word.length))) continue;
    if (at >= from) return at;
    if (first < 0) first = at;
  }
  return first;
}

export function nextScanWord(text: string, words: string[], from: number) {
  let next: { word: string; position: number } | undefined;
  let best = Infinity;
  for (const word of words) {
    const position = scanWordPosition(text, word, from);
    if (position < 0) continue;
    const distance = position >= from ? position - from : text.length - from + position;
    if (distance < best) {
      best = distance;
      next = { word, position };
    }
  }
  return next;
}

export function remainingScanWords(text: string, words: string[]) {
  return words.filter(word => scanWordPosition(text, word) >= 0);
}
