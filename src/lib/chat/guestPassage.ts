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
const modifiers = new Set('into those these they your than was were have'.split(' '));
const weakVerbs = new Set('use uses used say says said have was were'.split(' '));
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const terms = (text: string) => tokens(text).filter(word => !ignored.has(word));
const cueStart = /^[ \t]*(?:##[ \t]*)?\[((?:\d+:)?\d+:[0-5]\d)\](?=\s|$)/u;
const cueMarks = new RegExp(cueStart.source, 'gmu');
const boundary = /[.!?。！？]["'”’)]*(?=\s|$)/gu;
const abbreviation = /\b(?:Mr|Mrs|Dr|Ms|Prof|St|e\.g|i\.e|[A-Z])\.$/u;

// A near match on the subject alone cannot establish its requested attribute.
// Check the cited text itself, including when cue extraction shortened it.
const colourValue = /\b(?:black|white|gr[ae]y|red|orange|yellow|green|blue|purple|pink|brown|cyan|magenta|violet|indigo|turquoise|teal|scarlet|crimson|maroon|navy|gold|golden|silver|beige|ivory|amber|transparent|colou?rless)\b|#[0-9a-f]{3,8}\b/iu;
const placeValue = /\b(?:[Ii]n|[Aa]t|[Ff]rom|[Nn]ear|[Oo]utside|city of|town of|village of|country of|province of)\s+(?:the\s+)?\p{Lu}[\p{L}’-]+|^(?!The\b|This\b|That\b|It\b)\p{Lu}[\p{L}’-]+\s+(?:made|built|produced|founded|created|manufactured)\b/u;

const outcomes = new Set(['won', 'win', 'wins', 'winner', 'winners', 'victorious']);
const earnings = new Set('earn earns earned earnings wage wages salary salaries pay paid pays'.split(' '));
const periods = ['hour hourly', 'day daily', 'week weekly', 'month monthly', 'year yearly annually'].map(group => group.split(' '));
const amountWords = new Set('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million'.split(' '));
const currencies = new Set('dollar dollars pound pounds euro euros rand cents usd gbp eur'.split(' '));

function hasPay(text: string, cadence: string[] | undefined) {
  const words = tokens(text.replace(cueMarks, ''));
  if (!words.some(word => earnings.has(word))) return false;
  if (cadence && !words.some(word => cadence.includes(word))) return false;
  if (/\p{Sc}\s*\d/u.test(text)) return true;
  return words.some((word, i) => (/^\d+$/u.test(word) || amountWords.has(word))
    && (currencies.has(words[i + 1]) || (['per', 'a', 'an'].includes(words[i + 1])
      && periods.some(period => period.includes(words[i + 2])))));
}

// Separate the requested fact from the subject. An announcement can match
// every word of an event's name without identifying who won it. Likewise,
// terms about money or a transcript timestamp cannot establish a wage.
function requestedFact(question: string, phrase: string[]) {
  if (/\b(?:who|which)\b/iu.test(question) && phrase.some(word => outcomes.has(word))) {
    return {
      subject: phrase.filter(word => !outcomes.has(word)),
      accepts: (text: string) => !/[?？]|\b(?:no|not|never|unknown|undecided|unannounced|will|may|might|yet)\b/iu.test(text)
        && /\b(?:won|wins|victorious|winners?)\b/iu.test(text),
    };
  }
  if (/\bhow much\b/iu.test(question) && phrase.some(word => earnings.has(word))) {
    const cadence = periods.find(period => period.some(word => phrase.includes(word)));
    const omit = new Set(['much', 'money', 'per', 'each', 'every']);
    return {
      subject: phrase.filter(word => !earnings.has(word) && !cadence?.includes(word) && !omit.has(word)),
      accepts: (text: string) => hasPay(text, cadence),
    };
  }
}

// Recognise numbered list requests independently of literal quantities in a
// source. A list can name its members without repeating the category or count.
const listCounts = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
function requestedList(question: string) {
  const request = question.toLowerCase().match(/^(?:what|which|name|list)\s+(\w+)\s+\p{L}+\b.*\b(?:for|as|during|at|in|on|under)\s+(.+)$/u);
  if (!request) return;
  const size = /^[2-9]$/u.test(request[1]) ? Number(request[1]) : listCounts.indexOf(request[1]) + 2;
  const context = terms(request[2]);
  if (size >= 2 && context.length) return { size, context };
}

function hasList(excerpt: string, list: NonNullable<ReturnType<typeof requestedList>>) {
  const words = [...excerpt.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].filter(match => !ignored.has(match[0]));
  const at = words.findIndex((_, i) => list.context.every((word, offset) => words[i + offset]?.[0] === word));
  if (at === -1) return false;
  const last = words[at + list.context.length - 1];
  const tail = excerpt.slice(last.index + last[0].length).toLowerCase();
  const clause = tail.replace(/^\s*[:–—-]?\s*/u, '').split(/[;:.!?]/u, 1)[0];
  if (!/\band\b/u.test(clause)) return false;
  const items = clause.split(/\s*,\s*(?:and\s+)?|\s+and\s+/u);
  return items.length === list.size && items.every((item, i) => {
    const length = tokens(item).length;
    return length > 0 && length <= (i === 0 ? 8 : 5);
  });
}

type Span = { from: number; to: number; start: number; end: number };

// Offsets always refer to the untouched source. Keep the original layout for
// transcripts and counts where the line itself is significant.
function* passageSpans(lines: string[], byLine: boolean): Generator<Span> {
  let offset = 0, start = 0, from = 0;
  for (const [index, line] of lines.entries()) {
    const end = offset + line.length;
    if (byLine) {
      yield { from: index, to: index, start: offset, end };
    } else {
      if (!line.trim()) {
        start = end + 1;
        from = index + 1;
      } else {
        for (const stop of line.matchAll(boundary)) {
          const to = stop.index + stop[0].length;
          if (abbreviation.test(line.slice(Math.max(0, to - 10), to))) continue;
          yield { from, to: index, start, end: offset + to };
          start = offset + to;
          from = index;
        }
        // Avoid folding headings into the first sentence or growing without
        // bound in unpunctuated notes. A soft wrap belongs to the same quote.
        const next = lines[index + 1];
        const tail = line.slice(Math.max(0, start - offset)).trim();
        const heading = start === offset && tail.length < 48 && /^\p{Lu}/u.test(next || '')
          && /^[\p{L}\p{N} #–-]+$/u.test(tail);
        if (!tail || !next?.trim() || heading || end - start + next.length >= 1200) {
          if (tail) yield { from, to: index, start, end };
          start = end + 1;
          from = index + 1;
        }
      }
    }
    offset = end + 1;
  }
}

// Only count the question words, even for a book-sized source. This gives
// specific terms more influence than words repeated throughout the notebook.
function termWeights(query: string[], sources: ReadonlyArray<{ content?: string | null }>) {
  const counts = new Map(query.map(word => [word, 0]));
  let total = 0;
  if (query.length === 1) return { counts, weights: counts };
  for (const { content } of sources) {
    for (const [word] of (content || '').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
      total++;
      if (counts.has(word)) counts.set(word, counts.get(word)! + 1);
    }
  }
  const weights = new Map(query.map(word => [word, Math.min(10, Math.log((1 + total) / (1 + counts.get(word)!)))]));
  return { counts, weights };
}

// Prefer a tight group of matching words to scattered mentions. Measure
// the smallest interval that includes all matches, allowing repeated words.
function matchWidth(words: string[], matched: string[]) {
  if (matched.length < 2) return 1;
  const positions = new Map<string, number>();
  let width = words.length;
  for (const [index, word] of words.entries()) {
    if (!matched.includes(word)) continue;
    positions.set(word, index);
    if (positions.size === matched.length) {
      width = Math.min(width, index - Math.min(...positions.values()) + 1);
    }
  }
  return width;
}

// Keep the quote verbatim so the same passage can be located after a reload.
// PDF line breaks often leave part of the next sentence on the winning line.
function quotePassage(lines: string[], start: number, end: number, matched: string[], matchTerms: typeof terms) {
  const text = lines.slice(start, end + 1).join('\n').trim();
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
      if (abbreviation.test(passage.slice(Math.max(0, to - 10), to))) continue;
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
  const attribute = question.trim().match(/^(?:in\s+)?(?:what|which)\s+(colou?r|shade|hue|city|town|village|country|province)\b/iu);
  const evidence = attribute && (/^(?:colou?r|shade|hue)$/iu.test(attribute[1]) ? colourValue : placeValue);
  const list = requestedList(question.trim());
  // Keep topic words together even when a question introduces a speaker.
  const topic = question.match(/\b(?:say|says|said|write|writes|wrote) about (.+)/iu)?.[1];
  // In a passive count question the item is the topic. Keep its words
  // together so "blue trays" cannot match "blue lids and green trays".
  const counted = question.trim().match(/^how many\s+(.+?)\s+(?:were|was)\s+(.+)$/iu);
  const subject = counted ? terms(counted[1]) : [];
  const subjectQuestion = attribute ? question.trim().slice(attribute[0].length).replace(/['’]s\b/giu, '') : question;
  const rawPhrase = terms(topic || (counted ? counted[1] + ' ' + counted[2] : subjectQuestion));
  const fact = requestedFact(question, rawPhrase);
  const meaning = rawPhrase.find(word => ['call', 'mean', 'define', 'label', 'describe'].includes(word));
  const focus = meaning && rawPhrase.filter(word => word !== meaning).at(-1);
  const keywords = (fact?.subject ?? rawPhrase).filter(word => !modifiers.has(word));
  const phrase = fact || keywords.length >= (attribute ? 1 : 2) ? keywords : rawPhrase;
  const speaker = topic ? terms(question.split(/\b(?:say|says|said|write|writes|wrote) about /iu)[0]) : [];
  const query = [...new Set(phrase)];
  if (!query.length) return;
  const { counts, weights } = termWeights(query, sources);
  const uniqueListContext = list?.context.some(term => counts.get(term) === 1);
  // One shared word cannot establish a two-word topic. Never substitute a
  // different year, page, or date when the learner gave a number.
  const requiredMatches = Math.min(query.length, Math.max(2, Math.ceil(query.length / 2)));
  const numbers = query.filter(term => /^\p{N}+$/u.test(term) && term !== list?.size.toString());
  // A cue at [0:18] isn't evidence for "18 trays". Ignore cue numbers
  // during ranking and sentence selection unless the reader asks for that time.
  const requestedTimes = new Set(question.match(/\b(?:\d+:)?\d+:[0-5]\d\b/gu));
  const passageTerms = numbers.length ? (text: string) => terms(
    text.replace(cueMarks, (cue, time: string) => requestedTimes.has(time) ? cue : ''),
  ) : terms;
  // “What does X mean?” is commonly answered with “X means ...”.
  const matchTerms = meaning ? (text: string) => passageTerms(text).map(
    word => word === meaning + 's' ? meaning : word,
  ) : passageTerms;
  let best: Citation | undefined;
  let highest = -Infinity;
  const identity = question.trim().match(/^who is (?:the )?([\p{L}\p{N}]+)/iu)?.[1].toLowerCase();
  for (const source of sources) {
    const content = source.content || '';
    const lines = content.split('\n');
    const byLine = !!counted || source.type === 'youtube' || content.search(cueMarks) >= 0;
    // Standalone chapter headings distinguish the main text from a table
    // of contents or preface. Still allow answers unique to the preface.
    const body = byLine ? -1 : lines.findIndex((line, i) => /^\s*(?:book|chapter|part)\s+(?:[ivxlcdm]+|\d+)\.?\s*$/iu.test(line)
      && !lines[i - 1]?.trim() && !lines[i + 1]?.trim());
    let previous: string[] = [];
    let previousSpan: Span | undefined;
    let questionSpan: Span | undefined;
    for (const span of passageSpans(lines, byLine)) {
      const index = span.to;
      const line = content.slice(span.start, span.end);
      const current = matchTerms(line);
      const prior = previousSpan;
      const before = prior && prior.to >= span.from - 1 ? previous : [];
      // A quoted question alone omits its reply. Keep the next sentence
      // only when it is part of the same paragraph.
      if (best && questionSpan && questionSpan === prior && before.length && span.end - prior.start <= 1200) {
        best.excerpt = content.slice(prior.start, span.end).trim();
        best.chunk_lines_to = span.to + 1;
      }
      previous = current;
      previousSpan = span;
      if (!current.length || !query.some(term => current.includes(term))) continue;

      // A definition often opens the next sentence by repeating the term.
      // Keep the explanation together with the speaker's statement.
      const definition = !!focus && !byLine && current[0] === focus && before.includes(focus)
        && query.some(term => term !== focus && before.includes(term));
      // Otherwise only combine adjacent spans if both contribute distinct
      // terms. Require an outcome or wage in the subject's own sentence.
      const joinTerms = counted ? subject : query;
      const complementary = before.length > 0
        && (byLine || query.filter(term => current.includes(term) && before.includes(term)).length < 2)
        && joinTerms.some(term => before.includes(term) && !current.includes(term))
        && joinTerms.some(term => current.includes(term) && !before.includes(term));
      const joined = !fact && before.length > 0 && prior && span.end - prior.start <= 1200
        && (!counted || !/[.!?。！？]["'”’)]*\s*$/u.test(lines[index - 1]))
        && (definition || complementary);
      const lineTerms = joined ? [...before, ...current] : current;
      const words = new Set(lineTerms);
      const matched = query.filter(term => words.has(term));
      if (numbers.some(number => !words.has(number))) continue;
      // Relax the overlap threshold only for a unique list context. If the
      // topic repeats, require other evidence to disambiguate the lists.
      if (list && !list.context.every(term => words.has(term))) continue;
      if (!uniqueListContext && matched.length < requiredMatches) continue;
      // A name plus a generic verb isn't evidence for a missing topic.
      if (!uniqueListContext && matched.length < query.length && matched.filter(word => !weakVerbs.has(word)).length < 2) continue;
      if (subject.length && !lineTerms.some((word, start) =>
        word === subject[0] && subject.every((term, offset) => lineTerms[start + offset] === term))) continue;
      const phraseStart = lineTerms.findIndex((word, start) =>
        word === phrase[0] && phrase.every((term, offset) => lineTerms[start + offset] === term));
      const containsPhrase = phrase.length > 1 && phraseStart >= 0;
      const first = joined && prior ? prior : span;
      const excerpt = content.slice(first.start, span.end).trim();
      if (excerpt.length > 1200) continue;
      const raw: string[] = identity ? tokens(excerpt.replace(/['’]s\b/giu, 's')) : [];
      const statesIdentity = raw.some((word, i) => word === identity &&
        (raw[i - 1] === 'is' || (raw[i - 1] === 'the' && raw[i - 2] === 'is')));
      // A statement about a topic is more useful than a passing mention.
      const explainsTopic = topic && phraseStart >= 0 &&
        ['never', 'always', 'often', 'sometimes', 'has', 'had', 'will', 'must'].includes(lineTerms[phraseStart + phrase.length]);
      const mentionsSpeaker = speaker.some(term => words.has(term));
      const score = matched.reduce((sum, term) => sum + 2 + (weights.get(term) || 0), 0)
        + Number(containsPhrase) + Number(definition && joined) + (statesIdentity ? 2 : 0)
        + (mentionsSpeaker ? 2 : 0) + (explainsTopic ? 1 : 0)
        - (byLine ? 0 : 0.5 * Math.log(matchWidth(lineTerms, matched)))
        - (index < body ? 2 : 0);
      if (score <= highest) continue;
      // A PDF can put the quantity on the next line after a count cue.
      // Don't attach arbitrary preceding text, headings or entire paragraphs.
      const wrappedCount = counted && source.type === 'pdf' && /^\s*\p{N}/u.test(line)
        && /\S\s+\b(?:exactly|approximately|nearly|about|around|uses?|contains?|total of)\s*$/u.test(lines[index - 1] || '');
      const quote = byLine ? quotePassage(lines, joined || wrappedCount ? index - 1 : index, index, matched, matchTerms)
        : { excerpt, chunk_lines_from: first.from + 1, chunk_lines_to: index + 1 };
      if (evidence && !evidence.test(quote.excerpt)) continue;
      if (fact && !fact.accepts(quote.excerpt)) continue;
      if (list && !hasList(quote.excerpt, list)) continue;
      highest = score;
      questionSpan = !byLine && !joined && /[?？]["'”’)]*$/u.test(excerpt) ? span : undefined;
      best = { citation_id: 1, source_id: source.id, source_title: source.title,
        source_type: source.type, ...quote };
    }
  }
  return best;
}
