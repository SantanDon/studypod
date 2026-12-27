// Pure client/server helper. An outdated line can be repaired only if the
// excerpt occurs once. Never guess which repetition the reader was citing.
export function guestCitationLine(content, excerpt, hint) {
  if (!excerpt) return null;
  const first = content.indexOf(excerpt);
  if (first < 0) return null;
  if (content.indexOf(excerpt, first + 1) < 0) {
    let line = 1;
    for (let pos = 0; pos < first; pos++) if (content[pos] === '\n') line++;
    return line;
  }
  if (!Number.isSafeInteger(hint) || hint < 1) return null;
  let start = 0;
  for (let line = 1; line < hint; line++) {
    start = content.indexOf('\n', start) + 1;
    if (!start) return null;
  }
  const match = content.indexOf(excerpt, start);
  const end = content.indexOf('\n', start);
  return match >= 0 && (end < 0 || match <= end) ? hint : null;
}
