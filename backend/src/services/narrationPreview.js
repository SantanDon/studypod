// Keep a local voice audition to one short passage, even for PDFs without paragraph breaks.
export function narrationPreview(text) {
  const passage = (text.split(/\n{2,}/).find(p => p.trim().length >= 180) ?? text).trim();
  if (passage.length <= 360) return passage;
  const prefix = passage.slice(0, 360);
  const sentences = [...prefix.matchAll(/[.!?…]["'”’)]*(?=\s)/gu)];
  const end = sentences.at(-1);
  if (end && end.index >= 80) return prefix.slice(0, end.index + end[0].length);
  return prefix.replace(/\s+\S*$/u, "").trimEnd() || prefix;
}
