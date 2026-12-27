import type { Citation } from '@/types/message';

// Match the saved extractive answer without decoding arbitrary Markdown.
export function passageForStorage(excerpt: string) {
  return excerpt.replace(/([\\\x60*_{}[\]()<>!#~|])/g, '\\$1').replace(/\s+/g, ' ');
}

export const revisionGuide = {
  title: 'Weekly revision planner',
  description: 'Ask what to do on Friday, then follow the citation.',
  questions: ['What should I do on Friday?', 'How do I pick topics?', 'When do I revisit mistakes?'],
  content: [
    'Monday — Pick topics. List three questions from your last lesson. Circle the question you feel least ready to answer.',
    'Tuesday — Try answering the circled question from memory. Open your notes and underline the passage that corrects or completes your answer.',
    'Wednesday — Revisit mistakes. Cover the correction, answer again, and compare your wording with the original passage.',
    'Thursday — Write a new example for each topic and explain it aloud.',
    'Friday — Close your notes and take a three-question practice quiz. Mark each answer against its source and move one unfinished topic into next week.',
  ].join('\n\n'),
};

const ignored = new Set('a an and are at be can could did do does find for from how i in is it me my of on passage please should that the this to what when where which who with would'.split(' '));
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const terms = (text: string) => tokens(text).filter(word => !ignored.has(word));
const cueStart = /^[ \t]*(?:##[ \t]*)?\[((?:\d+:)?\d+:[0-5]\d)\](?=\s|$)/u;
const cueMarks = new RegExp(cueStart.source, 'gmu');

// Keep the quote verbatim so the same passage can be located after a reload.
// PDF line breaks often leave part of the next sentence on the winning line.
function quotePassage(lines: string[], start: number, end: number, matched: string[], matchTerms: typeof terms) {
  const text = lines.slice(start, end + 1).join('\n').trim();
  const boundary = /[.!?。！？]["'”’)]*(?=\s|$)/gu;
  function locate(passage: string, from: number, to: number) {
    const excerpt = passage.slice(from, to).trimStart();
    return {
      excerpt,
      chunk_lines_from: start + passage.slice(0, to - excerpt.length).split('\n').length,
      chunk_lines_to: start + passage.slice(0, to).split('\n').length,
    };
  }

  // Prefer a complete sentence containing all the matched terms. If the
  // answer spans sentences, keep the context needed to support the match.
  function complete(passage: string) {
    let from = 0;
    const found = new Set<string>();
    let context: ReturnType<typeof locate> | undefined;
    for (const stop of passage.matchAll(boundary)) {
      const to = stop.index + stop[0].length;
      if (/\b(?:Mr|Mrs|Dr|Ms|Prof|St|e\.g|i\.e|[A-Z])\.$/u.test(passage.slice(Math.max(0, to - 10), to))) continue;
      const present = new Set(matchTerms(passage.slice(from, to)));
      if (matched.every(word => present.has(word))) return locate(passage, from, to);
      for (const word of matched) if (present.has(word)) found.add(word);
      if (!context && found.size === matched.length) context = locate(passage, 0, to);
      from = to;
    }
    return context;
  }
  const exact = complete(text);
  if (exact) return exact;
  // Matching cues are already in [start, end]. A later timestamp starts a
  // new cue, even if the speaker's previous line had no punctuation.
  for (let next = end + 1; next < lines.length && next <= end + 3; next++) {
    if (!lines[next].trim() || cueStart.test(lines[next])) break;
    const full = lines.slice(start, next + 1).join('\n').trimStart();
    const wrapped = complete(full.slice(0, 1201));
    if (wrapped && wrapped.excerpt.length <= 1200) return wrapped;
    if (full.length >= 1200) break;
  }
  return locate(text, 0, text.length);
}

export function findGuestPassage(question: string, sources: ReadonlyArray<{ id: string; title: string; type: string; content?: string | null }>): Citation | undefined {
  // Keep topic words together even when a question introduces a speaker.
  const topic = question.match(/\b(?:say|says|said|write|writes|wrote) about (.+)/iu)?.[1];
  // In a passive count question the item is the topic. Keep its words
  // together so "blue trays" cannot match "blue lids and green trays".
  const counted = question.trim().match(/^how many\s+(.+?)\s+(?:were|was)\s+(.+)$/iu);
  const subject = counted ? terms(counted[1]) : [];
  const phrase = terms(topic || (counted ? counted[1] + ' ' + counted[2] : question));
  const speaker = topic ? terms(question.split(/\b(?:say|says|said|write|writes|wrote) about /iu)[0]) : [];
  const query = [...new Set(phrase)];
  if (!query.length) return;
  // One shared word cannot establish a two-word topic. Never substitute a
  // different year, page, or date when the learner gave a number.
  const requiredMatches = Math.min(query.length, Math.max(2, Math.ceil(query.length / 2)));
  const numbers = query.filter(term => /^\p{N}+$/u.test(term));
  // A cue at [0:18] isn't evidence for "18 trays". Ignore cue numbers
  // during ranking and sentence selection unless the reader asks for that time.
  const requestedTimes = new Set(question.match(/\b(?:\d+:)?\d+:[0-5]\d\b/gu));
  const matchTerms = numbers.length ? (text: string) => terms(
    text.replace(cueMarks, (cue, time: string) => requestedTimes.has(time) ? cue : ''),
  ) : terms;
  let best: Citation | undefined;
  let highest = 0;
  const identity = question.trim().match(/^who is (?:the )?([\p{L}\p{N}]+)/iu)?.[1].toLowerCase();
  for (const source of sources) {
    const lines = (source.content || '').split('\n');
    let previous: string[] = [];
    for (const [index, line] of lines.entries()) {
      const current = matchTerms(line);
      const before = previous;
      previous = current;
      if (!current.length || !query.some(term => current.includes(term))) continue;

      // PDF extraction wraps sentences. Only join lines when both contribute
      // distinct search terms, and never cross a blank paragraph boundary.
      const joinTerms = counted ? subject : query;
      const joined = before.length > 0 && (!counted || !/[.!?。！？]["'”’)]*\s*$/u.test(lines[index - 1]))
        && joinTerms.some(term => before.includes(term) && !current.includes(term))
        && joinTerms.some(term => current.includes(term) && !before.includes(term));
      const lineTerms = joined ? [...before, ...current] : current;
      const words = new Set(lineTerms);
      const matches = query.filter(term => words.has(term)).length;
      if (matches < requiredMatches || numbers.some(number => !words.has(number))) continue;
      if (subject.length && !lineTerms.some((word, start) =>
        word === subject[0] && subject.every((term, offset) => lineTerms[start + offset] === term))) continue;
      const phraseStart = lineTerms.findIndex((word, start) =>
        word === phrase[0] && phrase.every((term, offset) => lineTerms[start + offset] === term));
      const containsPhrase = phrase.length > 1 && phraseStart >= 0;
      const excerpt = joined ? (lines[index - 1] + '\n' + line).trim() : line.trim();
      const raw: string[] = identity ? tokens(excerpt.replace(/['’]s\b/giu, 's')) : [];
      const statesIdentity = raw.some((word, i) => word === identity &&
        (raw[i - 1] === 'is' || (raw[i - 1] === 'the' && raw[i - 2] === 'is')));
      // A statement about a topic is more useful than a passing mention.
      const explainsTopic = topic && phraseStart >= 0 &&
        ['never', 'always', 'often', 'sometimes', 'has', 'had', 'will', 'must'].includes(lineTerms[phraseStart + phrase.length]);
      const mentionsSpeaker = speaker.some(term => words.has(term));
      const score = matches * 4 + Number(containsPhrase) + (statesIdentity ? 2 : 0)
        + (mentionsSpeaker ? 2 : 0) + (explainsTopic ? 1 : 0);
      if (score <= highest) continue;
      highest = score;
      // A PDF can put the quantity on the next line after a count cue.
      // Don't attach arbitrary preceding text, headings or entire paragraphs.
      const wrappedCount = counted && source.type === 'pdf' && /^\s*\p{N}/u.test(line)
        && /\S\s+\b(?:exactly|approximately|nearly|about|around|uses?|contains?|total of)\s*$/u.test(lines[index - 1] || '');
      best = { citation_id: 1, source_id: source.id, source_title: source.title,
        source_type: source.type,
        ...quotePassage(lines, joined || wrappedCount ? index - 1 : index, index, query.filter(term => words.has(term)), matchTerms) };
    }
  }
  return best;
}
