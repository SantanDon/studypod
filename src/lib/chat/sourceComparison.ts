import type { Citation } from '@/types/message';
import { findGuestMatch } from './guestPassage';

type Sources = Parameters<typeof findGuestMatch>[1];

const key = (text: string) => text.normalize('NFKC').toLowerCase()
  .replace(/[’‘]/gu, "'").replace(/^[“"']|[”"']$/gu, '')
  .replace(/\.(?:pdf|txt|docx?|md)$/u, '').replace(/^the /u, '').trim();

const collection = /^(?:both|the two|each of the two) (?:books|sources|documents|texts|articles)$/iu;

// Resolve the entire title pair, so "and" in one title is not necessarily a separator.
function resolvePair(label: string, sources: Sources): Sources | undefined {
  if (collection.test(label)) return sources.length === 2 ? sources : [];
  if (!/ (?:and|&) /iu.test(label)) return;
  const titles = sources.map(source => key(source.title));
  if (titles.includes(key(label))) return;
  const pair = label.replace(/^both /iu, '');
  const choices: Sources[] = [];
  for (const separator of pair.matchAll(/ (?:and|&) /giu)) {
    const left = key(pair.slice(0, separator.index));
    const right = key(pair.slice(separator.index + separator[0].length));
    const a = titles.indexOf(left);
    const b = titles.indexOf(right);
    if (a === -1 && b === -1) continue;
    if (!left || !right || a === -1 || b === -1 || a === b ||
      a !== titles.lastIndexOf(left) || b !== titles.lastIndexOf(right)) return [];
    choices.push([sources[a], sources[b]]);
  }
  if (choices.length) return choices.length === 1 ? choices[0] : [];
  return undefined;
}

function splitRequest(request: string) {
  // Only distribute a shared predicate across explicitly paired subjects.
  // Leave shared topics intact and reject requests for a derived conclusion.
  if (!/^(?:who|what|where|when|why|how|which)\b/iu.test(request) || /[?？]/u.test(request)
    || /\b(?:compare|different|differ|same|similar|common|earlier|later|more|less|fewer|versus|than|respectively|instead|except|before|after|during|unless|if)\b/iu.test(request)) return;
  const pair = request.match(/^(\w+) (do|did|are|were|can|will|would|should|have) ([\p{L}’'-]+(?: [\p{L}’'-]+){0,2}) and ([\p{L}’'-]+(?: [\p{L}’'-]+){0,2}) each (.+)$/iu);
  if (pair) {
    const [, start, verb, a, b, predicate] = pair;
    if (key(a) === key(b) || /\b(?:and|or|each|both)\b/iu.test(predicate)) return;
    const singular = new Map([['do', 'does'], ['are', 'is'], ['were', 'was'], ['have', 'has']]);
    return [a, b].map(subject => ({
      subject,
      query: start.toLowerCase() + ' ' + (singular.get(verb.toLowerCase()) ?? verb) + ' ' + subject + ' ' + predicate,
    }));
  }
  if (/\b(?:and|or|each|both|respectively)\b/iu.test(request)) return;
  const shared = { subject: '', query: request };
  return [shared, shared];
}

// "Compare the … in A and B" can be answered with two direct readings.
// Never infer a difference, choose between repeated readings, or let a
// loosely related measurement stand in for a missing qualifier.
function measurementRequest(request: string) {
  const topic = request.match(/^compare (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,5})$/iu)?.[1];
  if (!topic || /\b(?:and|or|each|both|how|which|than|versus|before|after|except|if)\b/iu.test(topic)) return;
  const singular = topic.replace(/ies$/iu, 'y').replace(/([^s])s$/iu, '$1');
  // The grammar above allows letters, hyphens and spaces only.
  const phrase = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${singular}|${topic})(?![\\p{L}\\p{N}-])`, 'giu');
  return {
    query: `What was the ${singular}?`,
    supports(content: string, excerpt: string) {
      const occurrences = content.matchAll(phrase);
      if (occurrences.next().done || !occurrences.next().done) return false;
      const [prefix, tail] = excerpt.trim().split(phrase);
      if (!tail || !/^(?:\[(?:\d+:)?\d+:\d{2}\] )?(?:the )?$/iu.test(prefix)) return false;
      const value = tail.replace(/^(?: (?:at|in|for|of)(?: [\p{L}’-]+){1,5})?(?: (?:was|is|measured|reached) | ?[:=] ?)/iu, '');
      return value !== tail && /^[+−-]?\d+(?:[.,]\d+)?(?: ?[°%\p{L}µ/²³]+)?(?: at (?:[\p{L}]+|\d{1,2}:\d{2}))?\.?$/iu.test(value);
    },
  };
}

// A complete question on each side can have different predicates. Resolve
// explicit book titles before ranking so a match cannot cross that boundary.
function independentQuestions(parts: string[], sources: Sources): Citation[] {
  if (parts.length !== 2 || sources.length < 2) return [];
  const citations: Citation[] = [];
  for (const part of parts) {
    if (!/^(?:what|where|who|which|why|when|how)\b/iu.test(part) || /[?？]/u.test(part)) return [];
    let query = part;
    let scope = sources;
    for (const separator of part.matchAll(/,? (?:in|from|according to) /giu)) {
      const label = part.slice(separator.index + separator[0].length);
      const named = sources.filter(source => key(source.title) === key(label));
      if (named.length > 1 || resolvePair(label, sources)) return [];
      if (named.length) {
        scope = named;
        query = part.slice(0, separator.index);
        break;
      }
    }
    const result = findGuestMatch(query, scope);
    if (result.kind !== 'match' || !result.citation.excerpt ||
      citations.some(previous => previous.source_id === result.citation.source_id)) return [];
    citations.push({ ...result.citation, citation_id: citations.length + 1 });
  }
  return citations;
}

// undefined delegates an ordinary question to the single-source selector.
// [] means a comparison was requested but cannot be supported in full.
export function findSourceComparison(question: string, sources: Sources): Citation[] | undefined {
  const text = question.trim().replace(/\s+/gu, ' ').replace(/[?？.]$/u, '');
  if (!/\b(?:and|both|two)\b|&/iu.test(text)) return;
  const parts = text.split(/, and (?=(?:what|where|who|which|why|when|how)\b)/iu);
  if (parts.length > 1) return independentQuestions(parts, sources);
  const prefix = text.match(/^(in|from|across|according to|based on|using|at the (?:ends?|beginnings?) of) (.+?)[,:] (.+)$/iu);
  let label = prefix?.[2] ?? '';
  let request = prefix?.[3] ?? '';
  let books = label ? resolvePair(label, sources) : undefined;
  if (!prefix) {
    // A title may itself contain a preposition, as in "A Walk in Winter".
    const separators = /^compare /iu.test(text) ? /,? (?:in|across|from|according to|between|for) /giu : /,? (?:in|across|from|according to) /giu;
    for (const separator of text.matchAll(separators)) {
      const candidate = text.slice(separator.index + separator[0].length);
      const resolved = resolvePair(candidate, sources);
      if (resolved) {
        label = candidate;
        request = text.slice(0, separator.index);
        books = resolved;
        if (books.length) break;
      }
    }
  }
  if (!books) {
    const compare = text.match(/^(?:compare|contrast|between) (.+?)(?:[,:].*)?$/iu);
    if ((compare && resolvePair(compare[1], sources)) || /^compare /iu.test(text) || /\bboth (?:books|sources|documents|texts|articles)\b/iu.test(text)) return [];
    return;
  }
  const measurement = measurementRequest(request);
  const requests = measurement ? books.map(() => ({ subject: '', query: measurement.query })) : splitRequest(request);
  if (!requests || books.length !== 2 || books[0].id === books[1].id) return [];
  // An unordered collection gives no mapping between two names and two books.
  if (collection.test(label) && requests[0].subject) return [];

  const citations: Citation[] = [];
  for (const [i, book] of books.entries()) {
    const { query, subject } = requests[i];
    const result = findGuestMatch(query, [book]);
    if (result.kind !== 'match' || !result.citation.excerpt) return [];
    const { excerpt } = result.citation;
    if (measurement && !measurement.supports(book.content ?? '', excerpt)) return [];
    if (subject) {
      const words = (value: string) => ' ' + key(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
      if (!words(excerpt).includes(words(subject))) return [];
    }
    // A match from the middle cannot establish what happened at either end.
    if (prefix && /^at /iu.test(prefix[1])) {
      const content = book.content?.trim() ?? '';
      const width = Math.max(excerpt.length, Math.ceil(content.length / 10));
      const edge = /beginning/iu.test(prefix[1]) ? content.slice(0, width) : content.slice(-width);
      if (!edge.includes(excerpt)) return [];
    }
    citations.push({ ...result.citation, citation_id: i + 1 });
  }
  return citations;
}
