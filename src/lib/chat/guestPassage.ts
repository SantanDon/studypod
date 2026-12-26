import type { Citation } from '@/types/message';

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

// Keep the quote verbatim so the same passage can be located after a reload.
// PDF line breaks often leave part of the next sentence on the winning line.
function quotePassage(lines: string[], start: number, end: number, matched: string[]) {
  const text = lines.slice(start, end + 1).join('\n').trim();
  const boundary = /[.!?。！？]["'”’)]*(?=\s|$)/gu;
  for (const match of text.matchAll(boundary)) {
    const excerpt = text.slice(0, match.index + match[0].length);
    const present = new Set(terms(excerpt));
    if (matched.every(word => present.has(word))) {
      return { excerpt, chunk_lines_to: start + excerpt.split('\n').length };
    }
  }
  // Finish a wrapped sentence, without absorbing the following paragraph.
  for (let next = end + 1; next < lines.length && next <= end + 3; next++) {
    if (!lines[next].trim()) break;
    const stop = lines[next].match(/[.!?。！？]["'”’)]*(?=\s|$)/u);
    const full = lines.slice(start, next + 1).join('\n').trimStart();
    if (stop) {
      const excerpt = full.slice(0, full.length - lines[next].length + stop.index! + stop[0].length);
      if (excerpt.length <= 1200) return { excerpt, chunk_lines_to: next + 1 };
      break;
    }
    if (full.length >= 1200) break;
  }
  return { excerpt: text, chunk_lines_to: end + 1 };
}

export function findGuestPassage(question: string, sources: ReadonlyArray<{ id: string; title: string; type: string; content?: string | null }>): Citation | undefined {
  // Keep topic words together even when a question introduces a speaker.
  const topic = question.match(/\b(?:say|says|said|write|writes|wrote) about (.+)/iu)?.[1];
  const phrase = terms(topic || question);
  const speaker = topic ? terms(question.split(/\b(?:say|says|said|write|writes|wrote) about /iu)[0]) : [];
  const query = [...new Set(phrase)];
  if (!query.length) return;
  // One shared word cannot establish a two-word topic. Never substitute a
  // different year, page, or date when the learner gave a number.
  const requiredMatches = Math.min(query.length, Math.max(2, Math.ceil(query.length / 2)));
  const numbers = query.filter(term => /^\p{N}+$/u.test(term));
  let best: Citation | undefined;
  let highest = 0;
  const identity = question.trim().match(/^who is (?:the )?([\p{L}\p{N}]+)/iu)?.[1].toLowerCase();
  for (const source of sources) {
    const lines = (source.content || '').split('\n');
    let previous: string[] = [];
    for (const [index, line] of lines.entries()) {
      const current = terms(line);
      const before = previous;
      previous = current;
      if (!current.length || !query.some(term => current.includes(term))) continue;

      // PDF extraction wraps sentences. Only join lines when both contribute
      // distinct search terms, and never cross a blank paragraph boundary.
      const joined = before.length > 0 && query.some(term => before.includes(term) && !current.includes(term))
        && query.some(term => current.includes(term) && !before.includes(term));
      const lineTerms = joined ? [...before, ...current] : current;
      const words = new Set(lineTerms);
      const matches = query.filter(term => words.has(term)).length;
      if (matches < requiredMatches || numbers.some(number => !words.has(number))) continue;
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
      best = { citation_id: 1, source_id: source.id, source_title: source.title,
        source_type: source.type, chunk_lines_from: joined ? index : index + 1,
        ...quotePassage(lines, joined ? index - 1 : index, index, query.filter(term => words.has(term))) };
    }
  }
  return best;
}
