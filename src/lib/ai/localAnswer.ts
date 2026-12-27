// Some local models place private text inline even when thinking is disabled.
// Filter before caching, validating citations, saving a turn or painting a chunk.
const marker = /<(\/?)(think|thinking|reasoning|analysis)\s*>/gi;
const invalid = () => new Error("Local model returned incomplete reasoning tags. Please retry or select another model.");

export function localAnswerReader(onChunk?: (chunk: string) => void) {
  const hidden: string[] = [];
  let answer = "";
  let pending = "";

  function write(chunk: string) {
    const text = pending + chunk;
    // Keep a possible marker prefix across transport frames. A normal less-than
    // sign (e.g. "x < 3") must not swallow the rest of the visible answer.
    const start = text.lastIndexOf("<");
    const tail = start < 0 ? "" : text.slice(start);
    pending = /^<\/?[a-z]*\s*$/i.test(tail) ? tail : "";
    const ready = text.slice(0, text.length - pending.length);
    let cursor = 0;
    let visible = "";
    for (const match of ready.matchAll(marker)) {
      if (!hidden.length) visible += ready.slice(cursor, match.index);
      const tag = match[2].toLowerCase();
      if (!match[1]) hidden.push(tag);
      else if (hidden.pop() !== tag) throw invalid();
      cursor = match.index! + match[0].length;
    }
    if (!hidden.length) visible += ready.slice(cursor);
    if (!answer) visible = visible.trimStart();
    if (visible) {
      answer += visible;
      onChunk?.(visible);
    }
  }

  function finish() {
    if (hidden.length || /^<\/?(?:think|thinking|reasoning|analysis)\s*$/i.test(pending)) throw invalid();
    if (pending) onChunk?.(pending);
    return answer + pending;
  }
  return { write, finish };
}

export function localAnswer(text: string): string {
  const reader = localAnswerReader();
  reader.write(text);
  return reader.finish();
}
