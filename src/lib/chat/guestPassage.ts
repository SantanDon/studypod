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
const modifiers = new Set('into those these they we us our you your than was were have has he she him her himself herself themselves why his its their get as if'.split(' '));
const weakVerbs = new Set('use uses used say says said have was were'.split(' '));
const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const terms = (text: string) => tokens(text).filter(word => !ignored.has(word));
const cueStart = /^[ \t]*(?:##[ \t]*)?\[((?:\d+:)?\d+:[0-5]\d)\](?=\s|$)/u;
const cueMarks = new RegExp(cueStart.source, 'gmu');
const boundary = /[.!?。！？]["'”’)]*(?=\s|$)/gu;
const abbreviation = /\b(?:Mr|Mrs|Dr|Ms|Prof|St|e\.g|i\.e|[A-Z])\.$/u;
const qualification = /^\s*(?:(?:this|that|it)\s*,\s*)?(?:however|except|unless|nevertheless|provided that|only if)\b/iu;
const causalLink = /\b(?:because|therefore|as a result|due to|so (?:we|they|it|he|she|the)|which (?:made|meant|prevented)|the reason)\b/iu;
const questionEnd = /[?？]["'”’)]*$/u;
const clarification = /^\s*(?:what|why|who|where|how|which|when)\b(?:[^.!?？]{0,16}\b(?:he|she|it|they|you|that|this)\b[^.!?？]{0,18})?[?？]["'”’)]*$/iu;
// A named destination distinguishes motion from "going to explain ...".
const destination = /\b(?:go|going|went|gone|depart(?:ed|s)?|travel(?:led|ed|s)?|move[ds]?|return(?:ed|s)?)\s+(?:\p{L}+\s+){0,3}?(?:to|towards?|into|for)\s+(?:the\s+)?\p{Lu}[\p{L}’-]+/u;
const reply = /^\s*(?:["'“‘—-]\s*)?(?:yes|no|certainly|indeed|absolutely|of course|very true|i (?:think|mean|agree|suppose)|you mean)\b|\b(?:answered|replied)\b/iu;

// Common irregular verbs cannot be recovered by stripping an -ed suffix.
// Only expand them for queries using that verb, never the saved text.
const irregular = [
  'begin began begun', 'break broke broken', 'bring brought', 'build built', 'buy bought',
  'catch caught', 'choose chose chosen', 'come came', 'do does doing did done', 'draw drew drawn',
  'drink drank drunk', 'drive drove driven', 'eat ate eaten', 'fall fell fallen', 'feel felt',
  'find found', 'give gave given', 'go goes went gone', 'grow grew grown', 'hear heard',
  'hold held', 'keep kept', 'know knew known', 'leave left', 'lose lost', 'make made',
  'meet met', 'pay paid', 'run ran', 'see saw seen', 'send sent', 'speak spoke spoken',
  'take took taken', 'teach taught', 'tell told', 'think thought', 'throw threw thrown', 'wear wore worn', 'write wrote written',
].map(group => group.split(' '));

const pastForms = new Set(['had', 'was', 'were', ...irregular.flatMap(group => group.slice(1))]);
function followsEvent(line: string, sharesTopic: boolean) {
  const statement = line.replace(cueStart, '').trim();
  if (questionEnd.test(statement) || /^(?:#|next\b|later\b|meanwhile\b|in (?:another|a separate)\b)/iu.test(statement)) return false;
  // Instructions are often justified by the consequence of ignoring them.
  // Look for a prediction tied to the same subject, not another instruction.
  if (/\b(?:can|could|might|may|will|would)\b/iu.test(statement)) {
    return !/^(?:you|we|i)\b/iu.test(statement) && (sharesTopic || /^(?:it|this|that|they|otherwise|doing so)\b/iu.test(statement));
  }
  return tokens(statement).some((word, i) => i > 0 && (pastForms.has(word) || /^\p{L}{3,}ed$/u.test(word)));
}

// For a question about the holder of a role, mention alone is insufficient.
// Accept a direct identification in either order, or a name in apposition.
function requestedIdentity(question: string) {
  const role = question.match(/^who (?:is|was|are|were) (?:the|our|your|my) (\p{L}+(?:\s+\p{L}+)?)(?=\s+(?:at|in|on|for|of|from|during)\b|[?？]?$)/iu)?.[1];
  if (!role) return;
  // The capture above contains letters and whitespace only.
  const identify = new RegExp('\\b' + role.split(/\s+/u).join('\\s+') + "\\b(?![’']s)", 'giu');
  return (text: string) => {
    for (const { index, 0: word } of text.matchAll(identify)) {
      const before = text.slice(0, index);
      const after = text.slice(index + word.length);
      if (/\S\s+(?:is|was|are|were|became)\s+(?:(?:the|our|your|my)\s+)?$/iu.test(before)
        && !/\b(?:who|what|it|this|that|there)\s+(?:is|was|are|were)\s+(?:(?:the|our|your|my)\s+)?$/iu.test(before)) return true;
      if (/^(?:\s+(?:at|in|on|for|of|from|during)(?:\s+\p{L}+){1,5})?\s+(?:is|was|are|were|named|called)\s+(?:\p{Lu}|(?:a|an|the)\s)/u.test(after)
        || /^\s*[:,—]\s*\p{Lu}/u.test(after)
        || /\b\p{Lu}[\p{L}’'-]+,\s+(?:the|our|your|my)\s+$/u.test(before)) return true;
    }
    return false;
  };
}

// Expand just the question vocabulary, leaving the document and offsets
// untouched. Exact tokens win if the question itself uses multiple forms.
function inflections(query: string[]) {
  const forms = new Map(query.map(word => [word, word]));
  for (const word of query) {
    const base = word.replace(/ies$/u, 'y').replace(/([sxz]|[cs]h)es$/u, '$1').replace(/([^sui])s$/u, '$1');
    const group = irregular.find(words => words.includes(word) || words.includes(base));
    if (!group && !/^[a-z]{3,}$/u.test(base)) continue;
    const stem = base.replace(/([^e])e$/u, '$1');
    const variants = [base, base + 's', stem + 'ed', stem + 'ing', ...group ?? []];
    if (/[^aeiou]y$/u.test(base)) variants.push(base.slice(0, -1) + 'ies', base.slice(0, -1) + 'ied');
    if (/(?:[sxz]|[cs]h)$/u.test(base)) variants.push(base + 'es');
    if (base.endsWith('e')) variants.push(stem + 'ation', stem + 'ion');
    const root = base.replace(/(?:ed|ing|ation)$/u, '');
    if (root.length >= 4 && root !== base) variants.push(root, root + 'e', root + 'ed', root + 'ing');
    for (const variant of variants) if (!forms.has(variant)) forms.set(variant, word);
  }
  return forms;
}

// Require evidence of the action and its actor. In the passive voice the
// object comes first and the actor may have been left out altogether.
function actorEvidence(question: string, forms: Map<string, string>) {
  const action = question.toLowerCase().match(/^who\s+(\p{L}+)\s+/u)?.[1];
  if (!action || !forms.has(action) || (!action.endsWith('ed') && !pastForms.has(action))) return;
  return (text: string) => text.replace(cueMarks, '').split(boundary).some(sentence => {
    const words = tokens(sentence);
    return words.some((word, index) => {
      if (!index || forms.get(word) !== action) return false;
      const prior = words[index - (index > 1 && words[index - 1].endsWith('ly') ? 2 : 1)];
      if (!prior || /^(?:who|not|never|nobody|unknown|someone)$/u.test(prior)) return false;
      if (/^(?:was|were|is|are|been|be|being)$/u.test(prior)) {
        const by = words.indexOf('by', index + 1);
        const actor = words[by + (/^(?:an?|the)$/u.test(words[by + 1]) ? 2 : 1)];
        if (by < 0 || !actor || /^(?:unknown|nobody|someone)$/u.test(actor)) return false;
      }
      return words.some(term => forms.has(term) && forms.get(term) !== action);
    });
  });
}

// Instructions often describe an "if" clause as a state, for example
// "if it snows" vs "in snowy conditions". Only expand the condition.
const conditionGroups = ['rain raining rainy rainfall wet showers', 'snow snowfall snowy', 'ice icy frozen',
  'wind windy winds', 'heat hot', 'delay delayed late', 'closed closure', 'cancelled canceled cancellation']
  .map(group => group.split(' '));
function conditionalTerms(question: string, query: string[], forms: Map<string, string>) {
  const clause = question.match(/\bif\s+([^,?？]+)/iu)?.[1];
  if (!clause) return [];
  const condition = terms(clause).filter(term => query.includes(term) && !modifiers.has(term));
  for (const group of conditionGroups) {
    const term = group.map(word => forms.get(word)).find(word => word && condition.includes(word));
    if (term) for (const word of group) if (!forms.has(word)) forms.set(word, term);
  }
  return condition;
}

// Preserve the direction of a transfer. “Parcels from the shops” can also
// be expressed as “the shops' parcels” or “relieve the shops of their
// parcels”. A mention of shops and parcels alone leaves the roles unclear.
function sourceRelation(question: string, forms: Map<string, string>) {
  const words = tokens(question);
  const from = words.indexOf('from');
  if (from < 1) return;
  const owner = words.slice(from + 1).find(word => forms.has(word));
  const items = new Set(words.slice(0, from).filter(word => forms.has(word)));
  if (!owner || !items.size || items.has(owner)) return;
  return (text: string) => {
    // Give both plural and singular possessives the same trailing marker.
    const terms = tokens(text.replace(/s['’](?=\s)/giu, "s's")).map(word => forms.get(word) ?? word);
    const next = (i: number) => terms[i + Number(['the', 'a', 'an'].includes(terms[i]))];
    let reversed = false;
    for (const [i, word] of terms.entries()) {
      if (word === 'from' && items.has(terms[i - 1])) {
        if (next(i + 1) === owner) return 1;
        if (items.has(next(i + 1)) && terms.slice(0, i).includes(owner)) reversed = true;
      }
      if (word !== owner) continue;
      if (terms[i + 1] === 's' && items.has(terms[i + 2])) return 1;
      if (terms[i + 1] === 'of' && ['their', 'its', 'his', 'her'].includes(terms[i + 2])
        && items.has(terms[i + 3])) return 1;
    }
    return reversed ? -1 : 0;
  };
}

// A near match on the subject alone cannot establish its requested attribute.
// Check the cited text itself, including when cue extraction shortened it.
const colourValue = /\b(?:black|white|gr[ae]y|red|orange|yellow|green|blue|purple|pink|brown|cyan|magenta|violet|indigo|turquoise|teal|scarlet|crimson|maroon|navy|gold|golden|silver|beige|ivory|amber|transparent|colou?rless)\b|#[0-9a-f]{3,8}\b/iu;
const placeValue = /\b(?:[Ii]n|[Aa]t|[Ff]rom|[Nn]ear|[Oo]utside|city of|town of|village of|country of|province of)\s+(?:the\s+)?\p{Lu}[\p{L}’-]+|^(?!The\b|This\b|That\b|It\b)\p{Lu}[\p{L}’-]+\s+(?:made|built|produced|founded|created|manufactured)\b/u;

const outcomes = new Set(['won', 'win', 'wins', 'winner', 'winners', 'victorious']);
const earnings = new Set('earn earns earned earnings wage wages salary salaries pay paid pays'.split(' '));
const periods = ['hour hourly', 'day daily', 'week weekly', 'month monthly', 'year yearly annually'].map(group => group.split(' '));
const amountWords = new Set('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million'.split(' '));
const currencies = new Set('dollar dollars pound pounds euro euros rand cents usd gbp eur'.split(' '));

// Look for the quantity attached to the requested item. A date, cue time
// or the number of a different item is not evidence of the requested count.
function hasCount(text: string, subject: string[], forms: Map<string, string>) {
  const words = tokens(text.replace(cueMarks, '')).map(word => forms.get(word) ?? word);
  const amount = (word: string) => /^\d+$/u.test(word) || amountWords.has(word) || word === 'zero';
  return words.some((word, i) => {
    if (word !== subject[0] || !subject.every((term, j) => words[i + j] === term)) return false;
    if (amount(words[i - 1]) || words[i - 1] === 'no') return true;
    const after = i + subject.length;
    return amount(words[after]) || (/^(?:total|totaled|totalled|numbered|were|was|is|are)$/u.test(words[after])
      && amount(words[after + 1]));
  });
}

function hasPay(text: string, cadence: string[] | undefined, exact: boolean) {
  const words = tokens(text.replace(cueMarks, ''));
  if (!words.some(word => earnings.has(word))) return false;
  if (cadence && !words.some(word => cadence.includes(word))) return false;
  if (/\p{Sc}\s*\d/u.test(text)) return true;
  // A compensation rule can set a budget without specifying a number.
  // Keep the numeric requirement for questions asking for an exact figure.
  if (!exact && /\b(?:pay|paid|wages?|salar(?:y|ies)|earns?|earned)\b,?\s+(?:(?:just|only|barely|is|are|was|were)\s+){0,2}(?:enough|sufficient)\s+to\s+(?:meet|cover|pay|fund|buy|afford)\b/iu.test(text)) return true;
  return words.some((word, i) => (/^\d+$/u.test(word) || amountWords.has(word))
    && (currencies.has(words[i + 1]) || (['per', 'a', 'an'].includes(words[i + 1])
      && periods.some(period => period.includes(words[i + 2])))));
}

// Separate the requested fact from the subject. An announcement can match
// every word of an event's name without identifying who won it. Likewise,
// terms about money or a transcript timestamp cannot establish a wage.
function requestedFact(question: string, phrase: string[]) {
  if (/^(?:how old|(?:at )?(?:what|which) age)\b/iu.test(question)) {
    return {
      subject: phrase.filter(word => word !== 'age' && word !== 'old'),
      accepts: (text: string) => {
        const words = tokens(text.replace(cueMarks, ''));
        return words.some((word, i) => (/^\d+$/u.test(word) || amountWords.has(word))
          && (words[i - 1] === 'aged' || words[i - 1] === 'age'
            || (words[i - 1] === 'of' && words[i - 2] === 'age')
            || (/^(?:years?|months?)$/u.test(words[i + 1]) && words[i + 2] === 'old')));
      },
    };
  }
  if (/^(?:what|which) (?:is|are|was|were) the names? of\b/iu.test(question)) {
    return {
      subject: phrase.filter(word => !/^names?$/u.test(word)),
      accepts: (text: string) => /\b(?:[Nn]amed|[Cc]alled|[Nn]ames? (?:is|are|was|were))\s+["“‘']?\p{Lu}[\p{L}’-]+/u.test(text),
    };
  }
  if (/\b(?:who|which)\b/iu.test(question) && phrase.some(word => outcomes.has(word))) {
    return {
      subject: phrase.filter(word => !outcomes.has(word)),
      accepts: (text: string) => !/[?？]|\b(?:no|not|never|unknown|undecided|unannounced|will|may|might|yet)\b/iu.test(text)
        && /\b(?:won|wins|victorious|winners?)\b/iu.test(text),
    };
  }
  if (/\bhow much\b/iu.test(question) && phrase.some(word => earnings.has(word))) {
    const cadence = periods.find(period => period.some(word => phrase.includes(word)));
    const omit = new Set(['much', 'money', 'per', 'each', 'every', 'by', 'supposed', 'expected', 'exact', 'exactly']);
    const exact = /\b(?:exact(?:ly)?|amount|figure)\b/iu.test(question);
    const payer = question.match(/\bpaid\s+by\s+(.+?)(?=\s+(?:per|each|every)\b|[?？]?$)/iu);
    const parties = payer ? terms(payer[1]) : [];
    const subject = phrase.filter(word => !earnings.has(word) && !cadence?.includes(word) && !omit.has(word));
    const recipient = subject.filter(word => !parties.includes(word) && !modifiers.has(word));
    return {
      subject: payer ? [...subject, 'paid'] : subject,
      accepts: (text: string, preceding: string) => {
        if (!hasPay(text, cadence, exact)) return false;
        if (!payer) return true;
        const words = new Set(tokens(text));
        if (!parties.every(word => words.has(word))) return false;
        if (recipient.every(word => words.has(word))) return true;
        // A pronoun is evidence only with a nearby antecedent in this source.
        const context = new Set(tokens(preceding));
        return /\b(?:they|he|she)\b[^.!?]{0,50}\b(?:receive|paid)\b/iu.test(text)
          && recipient.every(word => context.has(word));
      },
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

function cueTime(line: string) {
  return cueStart.exec(line)?.[1].split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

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

// Dialogue sometimes repeats a question for clarification before giving
// the answer. Preserve all the intervening words and source coordinates.
function* withDialogue(spans: Iterable<Span>, text: string): Generator<Span> {
  let question: Span | undefined;
  let exchange: Span | undefined;
  for (const span of spans) {
    const line = text.slice(span.start, span.end);
    if (questionEnd.test(line)) {
      exchange = question && span.from - question.to <= 2 && clarification.test(line) ? question : undefined;
      question = span;
    } else {
      if (exchange && question && span.from - question.to <= 2 && span.end - exchange.start <= 800) {
        yield { ...span, start: exchange.start, from: exchange.from };
        exchange = question = undefined;
        continue;
      }
      exchange = question = undefined;
    }
    yield span;
  }
}

// Only count the question words, even for a book-sized source. This gives
// specific terms more influence than words repeated throughout the notebook.
function termWeights(query: string[], sources: ReadonlyArray<{ content?: string | null }>, forms: Map<string, string>) {
  const counts = new Map(query.map(word => [word, 0]));
  let total = 0;
  if (query.length === 1) return { counts, weights: counts };
  for (const { content } of sources) {
    for (const [word] of (content || '').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
      total++;
      const term = forms.get(word);
      if (term) counts.set(term, counts.get(term)! + 1);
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

// Preserve repeated terms and their order. A short sequence with intervening
// words is stronger evidence than two matches anywhere in a long paragraph.
function repeatedMatch(phrase: string[], words: string[], matched: string[]) {
  const sequence = phrase.filter(word => matched.includes(word));
  if (sequence.length < 3 || sequence.length === matched.length) return 0;
  let best = 0;
  for (const [i, word] of words.entries()) {
    if (word !== sequence[0]) continue;
    let next = 1;
    for (let j = i + 1; j < words.length && j < i + 2 * sequence.length; j++) {
      if (words[j] === sequence[next] && ++next === sequence.length) {
        best = Math.max(best, sequence.length / (j - i + 1));
        break;
      }
    }
  }
  return best;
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

type PassageSource = { id: string; title: string; type: string; content?: string | null };

export function findGuestPassage(question: string, sources: ReadonlyArray<PassageSource>): Citation | undefined {
  return findGuestPassages(question, sources, 1)[0];
}

// A local reranker can inspect several grounded candidates. Bound the pool
// and keep only short excerpts, never copies of entire notebooks.
export function findGuestPassages(input: string, sources: ReadonlyArray<PassageSource>, limit = 5): Citation[] {
  const capacity = Math.min(20, Math.floor(limit));
  if (!(capacity > 0)) return [];
  // Attribution is supporting context. The author is often unnamed in
  // their own answer, especially in transcripts and printed dialogue.
  const attribution = input.trim().match(/^according to ([^,?]+),\s*|,?\s+according to ([^,?]+)[?？]?$/iu);
  const requestText = attribution ? input.trim().replace(attribution[0], '') : input.trim();
  const question = requestText.replace(/^(what|who|where|when|how|why)['’]s\b/iu, '$1 is')
    .replace(/['’]re\b/giu, ' are').replace(/['’]s\b/gu, '');
  const attribute = question.trim().match(/^(?:in\s+)?(?:what|which)\s+(colou?r|shade|hue|city|town|village|country|province)\b/iu);
  const evidence = attribute && (/^(?:colou?r|shade|hue)$/iu.test(attribute[1]) ? colourValue : placeValue);
  const list = requestedList(question.trim());
  // Keep topic words together even when a question introduces a speaker.
  const topic = question.match(/\b(?:say|says|said|write|writes|wrote) about (.+)/iu)?.[1];
  // In a passive count question the item is the topic. Keep its words
  // together so "blue trays" cannot match "blue lids and green trays".
  const counted = question.trim().match(/^how many\s+(.+?)\s+(?:were|was)\s+(.+)$/iu);
  const subject = counted ? terms(counted[1]) : [];
  const count = question.match(/^how many\s+(.+?)(?=\s+(?:are|is|were|was|do|does|did|can|have|has|had|in|of|on|for|\p{L}+ed\s+(?:a|an|the))\b|[?？]?$)/iu);
  const item = count ? terms(count[1]) : [];
  const subjectQuestion = attribute ? question.trim().slice(attribute[0].length).replace(/['’]s\b/giu, '') : question;
  // A numbered category before an auxiliary expresses the desired answer
  // format. The evidence may list the items without repeating that category.
  const request = subjectQuestion.trim().replace(/^(?:what|which)\s+(\w+)\s+\p{L}+\s+(?=did|do|does|have|has)\b/iu,
    (prefix, count: string) => listCounts.includes(count.toLowerCase()) || /^[2-9]$/u.test(count) ? '' : prefix);
  const enumerated = request !== subjectQuestion.trim();
  // Keep "next to" as a single spatial relation. An unrelated "next"
  // in a previous caption must not move the citation to the earlier cue.
  const spatial = /\b(?:next to|beside)\b/iu.test(request);
  const normalise = (text: string) => spatial ? text.replace(/\bnext\s+to\b/giu, 'beside') : text;
  const rawPhrase = terms(normalise(topic || (counted ? counted[1] + ' ' + counted[2] : request)));
  const fact = requestedFact(question, rawPhrase);
  const meaning = rawPhrase.find(word => ['call', 'mean', 'define', 'label', 'describe'].includes(word));
  const focus = meaning && rawPhrase.filter(word => word !== meaning).at(-1);
  const keywords = (fact?.subject ?? rawPhrase).filter(word => !modifiers.has(word));
  const identity = requestedIdentity(question);
  const phrase = fact || identity || keywords.length >= (attribute ? 1 : 2) ? keywords : rawPhrase;
  const speaker = topic ? terms(question.split(/\b(?:say|says|said|write|writes|wrote) about /iu)[0])
    : attribution ? terms(attribution[1] || attribution[2]) : [];
  const query = [...new Set(phrase)];
  if (!query.length) return [];
  // A property query must establish the property, even when the subject is
  // described in detail. Passive action queries can omit the category.
  const property = !attribute && !/\b\w+ed\s+to\b/iu.test(question)
    && question.trim().match(/^(?:what|which)\s+(\p{L}+)\s+(?:is|are|was|were)\s+(?:a|an|the)\b/iu)?.[1].toLowerCase();
  const nominal = !fact && /^(?:what|which)\s+(?:is|are|was|were)\s+the\s+\p{L}+\s+of\b/iu.test(question);
  // Identify the requested object before its contextual qualifiers. A date
  // or location in the question cannot substitute for a missing field.
  const head = !fact && question.match(/^(?:what|which)\s+(?:is|are|was|were)\s+the\s+(.+?)\s+(?:of|for|at|in|on|from|during)\s+\S/iu);
  // A direct request for a property of an object needs both. A broad
  // category question ("what kind of ...") can be answered by an example.
  const qualifier = !attribute && question.match(/^(?:what|which)\s+(?!kind\b|type\b|sort\b|\p{L}+s\b)(\p{L}+)\s+of\s+(?:the\s+)?(\p{L}+)/iu);
  const requiredField = qualifier ? terms(qualifier[1] + ' ' + qualifier[2]).filter(term => query.includes(term)) : [];
  const field = head ? terms(head[1]).filter(term => query.includes(term)) : [];
  const why = /^why\b/iu.test(question);
  const route = /^where\b.*\b(?:go|went|gone|going|travel|move|return|depart)\b/iu.test(question);
  // In "During ..., what ...?" the setting supports the search, but the
  // words the learner asks about should carry more weight than the setting.
  const focusClause = question.match(/,\s*(?:what|where|which|why|when|who|how)\b(.+)/iu);
  const focusTerms = focusClause ? terms(focusClause[1]).filter(term => query.includes(term)) : [];
  const forms = inflections(query);
  const actor = !fact && actorEvidence(question, forms);
  const condition = conditionalTerms(question, query, forms);
  const actionTerms = condition.length ? query.filter(term => !condition.includes(term)) : [];
  const relation = sourceRelation(question, forms);
  const { counts, weights } = termWeights(query, sources, forms);
  const names = new Set((question.match(/\b\p{Lu}[\p{Ll}’-]+/gu) || []).map(name => name.toLowerCase()).filter(name => counts.get(name)));
  const primaryName = [...names].sort((a, b) => counts.get(a)! - counts.get(b)!)[0];
  const uniqueListContext = list?.context.some(term => counts.get(term) === 1);
  // One shared word cannot establish a two-word topic. Never substitute a
  // different year, page, or date when the learner gave a number.
  const requiredMatches = Math.min(query.length, Math.max(2, Math.ceil(query.length / 2)));
  const numbers = query.filter(term => /^\p{N}+$/u.test(term) && term !== list?.size.toString());
  // A cue at [0:18] isn't evidence for "18 trays". Ignore cue numbers
  // during ranking and sentence selection unless the reader asks for that time.
  const requestedTimes = new Set(question.match(/\b(?:\d+:)?\d+:[0-5]\d\b/gu));
  const vocabulary = [...forms.keys()].some(word => ignored.has(word))
    ? (text: string) => tokens(text).filter(word => !ignored.has(word) || forms.has(word)) : terms;
  const passageTerms = numbers.length ? (text: string) => vocabulary(
    text.replace(cueMarks, (cue, time: string) => requestedTimes.has(time) ? cue : ''),
  ) : vocabulary;
  // “What does X mean?” is commonly answered with “X means ...”.
  const matchTerms = (text: string) => passageTerms(normalise(text)).map(word => forms.get(word) ?? word);
  const ranked: { score: number; citation: Citation }[] = [];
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
    let pending: { start: number; citation: Citation; shortReply?: boolean } | undefined;
    const spans = passageSpans(lines, byLine);
    for (const span of byLine || fact ? spans : withDialogue(spans, content)) {
      const index = span.to;
      const line = content.slice(span.start, span.end);
      const current = matchTerms(line);
      const prior = previousSpan;
      const adjacent = prior && prior.to >= span.from - 1;
      const response = !byLine && prior && span.from - prior.to === 2 && !questionEnd.test(line)
        && questionEnd.test(content.slice(Math.max(prior.start, prior.end - 8), prior.end));
      const before = adjacent || response ? previous : [];
      // Printed dialogue places speakers in separate paragraphs. Only cross
      // one blank line for a clear response, never for a new topic or cue.
      const last = pending;
      pending = undefined;
      if (last && prior && span.from - prior.to <= 2 && span.end - last.start <= 1200) {
        const { citation, start } = last;
        const answer = !byLine && questionEnd.test(citation.excerpt || '') && (adjacent || reply.test(line));
        const followUp = last.shortReply && /^\s*(?:he|she|it|they|this|that)\b/iu.test(line);
        // A cause may follow as a statement without a linking word. Take
        // just one adjacent clause, bounded by time, topic and paragraph.
        const explicit = why && causalLink.test(line);
        const reason = why && !causalLink.test(citation.excerpt || '')
          && (adjacent ? explicit || followsEvent(line, query.some(term => current.includes(term) && before.includes(term)))
            : !byLine && explicit && questionEnd.test(citation.excerpt || ''));
        const previousTime = byLine && reason ? cueTime(lines[prior.to]) : undefined;
        const nextTime = byLine && reason ? cueTime(line) : undefined;
        const nearby = !byLine || (previousTime !== undefined && nextTime !== undefined
          && nextTime >= previousTime && nextTime - previousTime <= 60);
        if (answer || followUp || (!byLine && adjacent && qualification.test(line)) || (reason && nearby)) {
          citation.excerpt = content.slice(start, span.end).trim();
          citation.chunk_lines_to = span.to + 1;
          // A short affirmation or denial may only introduce the explanation.
          if (answer && current.length <= 3 && !questionEnd.test(line) && reply.test(line)) {
            pending = { citation, start, shortReply: true };
          }
        }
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
      const joined = !fact && !actor && !condition.length && before.length > 0 && prior && span.end - prior.start <= 1200
        && (!counted || !/[.!?。！？]["'”’)]*\s*$/u.test(lines[index - 1]))
        && (definition || complementary);
      const lineTerms = joined ? [...before, ...current] : current;
      const words = new Set(lineTerms);
      const matched = query.filter(term => words.has(term));
      if (condition.length) {
        // A short condition can hinge on a single qualifier. Longer
        // hypotheticals allow paraphrase but must still describe the action.
        const minimum = condition.length <= 3 ? condition.length : Math.ceil(condition.length / 2);
        if (condition.filter(term => words.has(term)).length < minimum) continue;
        if (actionTerms.length > 1 && !actionTerms.some(term => words.has(term))) continue;
      }
      if (property && (!words.has(property) || (primaryName && !words.has(primaryName)))) continue;
      if (requiredField.some(term => !words.has(term))) continue;
      if (field.length >= 2 && !field.every(term => words.has(term))) continue;
      if (numbers.some(number => !words.has(number))) continue;
      // Relax the overlap threshold only for a unique list context. If the
      // topic repeats, require other evidence to disambiguate the lists.
      if (list && !list.context.every(term => words.has(term))) continue;
      // A rare subject with a second matching term is often stronger evidence
      // than several generic action words. Keep stricter checks for fact slots.
      const flexible = !fact && !list && !property && !/^how many\b/iu.test(question) && !attribute && matched.length >= 2;
      const repetition = flexible && phrase.length > query.length
        ? repeatedMatch(phrase, tokens(line).map(word => forms.get(word) ?? word), matched) : 0;
      if (nominal && !repetition && matched.length !== query.length) continue;
      const hasDestination = route && destination.test(line);
      const anchored = flexible && (hasDestination || repetition > 0 || matched.some(term => term === primaryName || (weights.get(term) || 0) >= 9));
      if (!uniqueListContext && !anchored && matched.length < requiredMatches) continue;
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
      if (enumerated && !/\b(?:and|or)\b|[,;]/iu.test(excerpt)) continue;
      const direction = relation?.(excerpt);
      if (direction === -1) continue;
      if (identity && !identity(excerpt)) continue;
      // A statement about a topic is more useful than a passing mention.
      const explainsTopic = topic && phraseStart >= 0 &&
        ['never', 'always', 'often', 'sometimes', 'has', 'had', 'will', 'must'].includes(lineTerms[phraseStart + phrase.length]);
      const mentionsSpeaker = speaker.some(term => words.has(term));
      // A related grammatical form is useful evidence but weaker than an
      // exact match. An explicit relationship is worth one additional term.
      const literal = new Set(tokens(excerpt));
      const support = matched.reduce((sum, term) => {
        const weight = weights.get(term) || 0;
        return sum + (literal.has(term) ? 2 : 1) + weight * (term === primaryName || focusTerms.includes(term) ? 1.5 : 1);
      }, 0);
      const width = matchWidth(lineTerms, matched);
      const subjectPair = query.length > 2 && words.has(query[0]) && words.has(query[1]);
      // A weak extra word far from the rest of the phrase shouldn't be
      // enough to move the answer to a different sentence or speaker.
      const spread = Math.max(0, width - Math.max(24, matched.length * 6));
      // A new name in the second sentence can mark a change of subject.
      // Prefer the named subject followed by its own description.
      const leadIn = joined && !byLine && primaryName && !before.includes(primaryName) ? before.length : 0;
      const score = support + (direction === 1 ? support / matched.length : 0)
        + (hasDestination ? support : 0)
        + Number(subjectPair) + Number(words.has(query[0])) + repetition * 10
        + Number(containsPhrase) + Number(definition && joined)
        + (mentionsSpeaker ? 2 : 0) + (explainsTopic ? 1 : 0)
        - (byLine ? 0 : 0.5 * Math.log(width) + Math.min(12, spread * 0.5))
        - Math.min(2, leadIn / 20) - (index < body ? 2 : 0);
      if (ranked.length === capacity && score <= ranked[capacity - 1].score) continue;
      // A PDF can put the quantity on the next line after a count cue.
      // Don't attach arbitrary preceding text, headings or entire paragraphs.
      const wrappedCount = counted && source.type === 'pdf' && /^\s*\p{N}/u.test(line)
        && /\S\s+\b(?:exactly|approximately|nearly|about|around|uses?|contains?|total of)\s*$/u.test(lines[index - 1] || '');
      const quote = byLine ? quotePassage(lines, joined || wrappedCount ? index - 1 : index, index, matched, matchTerms)
        : { excerpt, chunk_lines_from: first.from + 1, chunk_lines_to: index + 1 };
      if (evidence && !evidence.test(quote.excerpt)) continue;
      if (item.length && !hasCount(quote.excerpt, item, forms)) continue;
      if (fact && !fact.accepts(quote.excerpt, content.slice(Math.max(0, first.start - 1000), first.start))) continue;
      if (actor && !actor(quote.excerpt)) continue;
      if (list && !hasList(quote.excerpt, list)) continue;
      const citation = { citation_id: 1, source_id: source.id, source_title: source.title,
        source_type: source.type, ...quote };
      if (!byLine || (why && quote.chunk_lines_to === index + 1)) {
        pending = { citation, start: byLine ? content.indexOf(quote.excerpt, first.start) : first.start };
      }
      ranked.push({ score, citation });
      ranked.sort((a, b) => b.score - a.score);
      if (ranked.length > capacity) ranked.pop();
    }
  }
  return ranked.map(({ citation }, index) => ({ ...citation, citation_id: index + 1 }));
}
