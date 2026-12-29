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
const clarification = /^\s*["'“‘]?(?:what|why|who|where|how|which|when)\b(?:[^.!?？]{0,16}\b(?:he|she|it|they|you|that|this)\b[^.!?？]{0,18})?[?？]["'”’)]*$/iu;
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
  if (sharesTopic && /^for\b(?!\s+(?:example|instance|more)\b)/iu.test(statement)) return true;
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
      if (/^(?:\s+(?:at|in|on|for|of|from|during)(?:\s+\p{L}+){1,5})?\s+(?:is|was|are|were|named|called)\s+(?:\p{Lu}|(?:a|an|the)\s)/u.test(after.replace(/^,\s+[^,;.!?]{1,36},/u, ''))
        || /^\s*[:,—]\s*\p{Lu}/u.test(after)
        || /\b\p{Lu}[\p{L}’'-]+,\s+(?:the|our|your|my)\s+$/u.test(before)) return true;
    }
    return false;
  };
}

// "My dog" identifies the owner only inside their own attributed words.
// Keep the person's name, the possession and its name in a single statement.
function requestedName(question: string) {
  const request = question.match(/^what(?: is| was|['’]s) the name of (?:the )?(\p{L}+)['’]s (\p{L}+(?: \p{L}+)?)[?？]?$/iu);
  if (!request) return;
  const [, owner, item] = request;
  const possession = new RegExp("\\b(" + owner + "['’]s|my|our)\\s+" + item.replace(' ', '\\s+') + '\\b', 'giu');
  const speaker = new RegExp('\\b(?:' + owner + '\\s+(?:said|replied|answered|explained|wrote)|(?:said|replied|answered)\\s+' + owner + ')\\b[^“”"!?;.]{0,80}[“"][^”"]*$', 'iu');
  return {
    subject: tokens(owner + ' ' + item),
    accepts: (text: string) => {
      if (questionEnd.test(text)) return false;
      for (const match of text.matchAll(possession)) {
        const before = text.slice(0, match.index);
        if (/^(?:my|our)$/iu.test(match[1]) && !speaker.test(before)) continue;
        const after = text.slice(match.index + match[0].length);
        if (/\b(?!(?:Who|What|It|That|This)\b)\p{Lu}[\p{L}’-]+(?:['’]s| (?:is|was))\s+$/u.test(before)
          || /^,?\s+(?:(?:is|was)\s+)?(?:(?:named|called)\s+)?["“‘']?\p{Lu}[\p{L}’-]+/u.test(after)) return true;
      }
      return false;
    },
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
    if (/[aeiou]l$/u.test(base)) variants.push(base + 'led', base + 'ling');
    if (/(?:[sxz]|[cs]h)$/u.test(base)) variants.push(base + 'es');
    if (base.endsWith('e')) variants.push(stem + 'ation', stem + 'ion');
    const root = base.replace(/(?:ed|ing|ation)$/u, '');
    if (root.length === 3 && base.endsWith('ing')) variants.push(root + 'e');
    if (root.length >= 4 && root !== base) variants.push(root, root + 'e', root + 'ed', root + 'ing', root + 'al');
    if (root !== base && root.endsWith('t') && root.length >= 4) variants.push(root + 'ion');
    for (const variant of variants) if (!forms.has(variant)) forms.set(variant, word);
  }
  return forms;
}

// A progressive object question needs the action and its complement, not
// just the characters and circumstances. A description of an item held in
// hand or worn on the body can supply the same evidence as the verb itself.
function requestedObject(question: string) {
  const request = question.toLowerCase().match(/^what (?:is|are|was|were) (?:the )?(\p{L}+) (\p{L}{2,}ing)(?= (?:at|in|on|from|for|to|when|while|during|before|after|as)\b|[?？]?$)/u);
  if (!request) return;
  const [, actor, verb] = request;
  const stem = verb.slice(0, -3);
  const variants = new Set([verb, stem, stem + 'e', stem + 'ed', ...irregular.find(group => group.includes(stem) || group.includes(stem + 'e')) ?? []]);
  if (/[^aeiou]y$/u.test(stem)) variants.add(stem.slice(0, -1) + 'ied');
  const description = verb === 'carrying' ? /\b(?:with|had|has)\s+(?:[\p{L}’-]+\s+){1,8}in\s+(?:one|each|both|his|her|their|its)\s+(?:hands?|arms?)\b/iu
    : verb === 'wearing' ? /\b(?:with|had|has)\s+(?:[\p{L}’-]+\s+){1,8}on\s+(?:his|her|their|its)\s+\p{L}+/iu : undefined;
  const action = new RegExp('\\b(?:' + [...variants].join('|') + ')\\s+(?:(?:an?|the|his|her|its|their|some)\\s+)?(\\p{L}+)\\b', 'giu');
  const subject = new RegExp('\\b' + actor + '\\b', 'iu');
  const pronoun = /^\s*(?:he|she|it|they)\b/iu;
  // Allow a relative clause describing the same actor. A second subject
  // or a perception verb ("saw someone carrying") changes the attribution.
  const link = /^\s*,?\s*(?:(?:(?:who|that|which)\s+)?(?:is|was|are|were)\s+\p{L}+ing\b[^,]{0,90},\s*)?(?:(?:is|was|are|were|\p{L}+ly)\s+)*$/iu;
  return {
    verb, description, variants,
    accepts: (text: string) => {
      if (questionEnd.test(text)) return false;
      const sentences = text.split(boundary);
      return sentences.some((sentence, i) => {
        const named = sentence.match(subject) ?? (i && subject.test(sentences[i - 1]) && sentence.match(pronoun));
        if (!named) return false;
        const clause = sentence.slice((named.index ?? 0) + named[0].length).split(/[;:]|\b(?:but|whereas|while)\b/iu)[0];
        const indirect = description?.exec(clause);
        if (indirect && !/\b(?:\p{Lu}\p{L}+|not|never|no|without|wasn['’]t|isn['’]t)\b/u.test(clause.slice(0, indirect.index))) return true;
        for (const match of clause.matchAll(action)) {
          const object = match[1].toLowerCase();
          if (ignored.has(object) || modifiers.has(object) || /^(?:again|alone|now|then|away|here|there|before|after|while|during|but|or|by|\p{L}+ly)$/u.test(object)) continue;
          if (link.test(clause.slice(0, match.index))) return true;
        }
        return false;
      });
    },
  };
}

// Require evidence of the action and its actor. In the passive voice the
// object comes first and the actor may have been left out altogether.
function actorEvidence(question: string, forms: Map<string, string>) {
  const action = question.toLowerCase().match(/^who\s+(\p{L}+)\s+/u)?.[1];
  if (!action || !forms.has(action) || (!action.endsWith('ed') && !pastForms.has(action))) return;
  // An offer can be reported indirectly or spoken in the first person.
  // A named speaker alone doesn't establish who volunteered for the task.
  const offer = question.match(/^who (?:offered|volunteered) to (.+)/iu);
  const task = offer && terms(offer[1].replace(/\bpick up\b/iu, 'pick')).filter(word => !modifiers.has(word));
  if (task?.[0] === 'pick' && /\bpick up\b/iu.test(question)) {
    for (const word of ['collect', 'collected', 'fetch', 'fetched']) forms.set(word, 'pick');
  }
  return (text: string) => text.replace(cueMarks, '').split(boundary).some(sentence => {
    const words = tokens(sentence);
    if (task?.length) {
      if (questionEnd.test(text)) return false;
      const spoken = sentence.match(/^\s*\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){0,3}:\s*I(?:\s+(?:can|will|could)|['’]ll)\s+(.+)/u);
      const work = tokens(spoken?.[1] ?? sentence).map(word => forms.get(word) ?? word);
      if (/\b(?:not|never|cannot|won['’]t)\b/iu.test(sentence) || !task.every(word => work.includes(word))) return false;
      if (spoken) return work[0] === task[0];
    }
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
  if (condition.includes('missing')) {
    for (const word of ['lost', 'absent', 'gone', 'detached']) if (!forms.has(word)) forms.set(word, 'missing');
  }
  return condition;
}

// An origin question can name the kind of answer it expects. The category
// itself need not appear, but the passage must link the subject to an origin.
function requestedOrigin(question: string) {
  const request = question.match(/^(?:what|which)\b.+?\b(?:does|do|did|can|could)\s+(.+?)\s+(?:\p{L}+ly\s+)?(arise|emerge|originate|stem|result|come|develop|grow|evolve|derive)\s+(?:from|out of)[?？]?$/iu);
  if (!request) return;
  const subject = terms(request[1]).filter(word => !modifiers.has(word));
  const action = request[2].toLowerCase();
  const forms = inflections([...subject, action]);
  if (action === 'arise') for (const form of ['arose', 'arisen']) forms.set(form, action);
  if (!subject.length) return;
  return {
    subject: [...subject, action],
    accepts: (text: string) => text.split(clauseBreak).some(clause => {
      const words = tokens(clause).map(word => forms.get(word) ?? word);
      const verb = words.indexOf(action);
      if (verb < 1 || /^(?:do|does|did|can|could|would|will)$/u.test(words[0])) return false;
      const before = words.slice(0, verb);
      while (before.at(-1) !== subject.at(-1) && /^(?:can|could|may|might|will|would|has|have|\p{L}+ly)$/u.test(before.at(-1) ?? '')) before.pop();
      if (!subject.every((word, i) => word === before[before.length - subject.length + i])) return false;
      if (before.some(word => /^(?:not|never|cannot|what|which)$/u.test(word))) return false;
      const after = words.slice(verb + 1);
      const offset = after[0] === 'from' ? 1 : after[0] === 'out' && after[1] === 'of' ? 2 : 0;
      return offset > 0 && after.slice(offset).some(word => !ignored.has(word) && !modifiers.has(word));
    }),
  };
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
const metalValue = /\b(?:alumini?um|brass|bronze|chromium|cobalt|copper|gold|iron|lead|magnesium|mercury|nickel|platinum|silver|steel|tin|titanium|zinc)\b/iu;

// An example using a term does not establish what that term means. Keep
// the topic intact and use any named lesson as a source constraint.
function requestedDefinition(question: string) {
  const request = question.match(/^what (?:does|do) (.+?) mean(?: (?:in|from) (.+?))?[?？]?$/iu)
    ?? question.match(/^(?:define|what is the (?:definition|meaning) of) (.+?)(?: (?:in|from) (.+?))?[?？]?$/iu);
  if (!request) return;
  const topic = tokens(request[1].replace(/^(?:the )?(?:term|word|phrase) /iu, ''));
  if (!topic.length || topic.length > 8) return;
  const statement = new RegExp('\\b' + topic.join(' ') +
    ' (?:(?:means?|refers? to|denotes?|stands? for|(?:is|are) defined as) |(?:is|are) (?:an?|the) )(?!not |never |(?:(?:first|second|last|only) )?example\\b)\\p{L}', 'iu');
  return {
    subject: terms(topic.join(' ')),
    context: terms(request[2] ?? ''),
    accepts: (text: string) => !questionEnd.test(text) && text.split(/[;.!?]/u).some(clause =>
      statement.test(tokens(clause).join(' '))),
  };
}

// A quotation defining X as Y must state that relationship in order.
// For associations with a category, find a value linked to the topic
// instead of ranking the words "associated with" or a book attribution.
function requestedRelation(question: string) {
  const definition = question.match(/\b(?:defining|defines?|describing|describes?) (.+?) as (.+)/iu);
  const pair = question.match(/^(?:what|which) (metal|colou?r) (?:is|was) (?:associated|paired|linked|connected) with (.+?)(?: (?:in|from) .+? (?:story|tale|account|book|report|example))?[?？]?$/iu);
  const target = definition?.[1] ?? pair?.[2];
  if (!target || question.length > 1200) return;
  // Only tokenized letters and numbers from the request enter the pattern.
  const topic = tokens(target.replace(/^(?:an?|the) /iu, '')).join(' ');
  const meaning = tokens(definition?.[2] ?? '').join(' ');
  if (!topic || (definition && !meaning)) return;
  const subject = terms(topic + ' ' + meaning);
  const value = pair?.[1].toLowerCase() === 'metal' ? metalValue : colourValue;
  const link = '(?:(?:is |was |are |were )?(?:associated|linked|paired|connected) with|to be|for|made of|is|was) (?:the |an? )?';
  const statement = definition
    ? '\\b' + topic + ' (?:(?:which|that|who) )?(?:(?:is|was|are|were|means?) (?:nothing (?:else )?than )?|(?:is |was )?defined as )' + meaning + '\\b'
    : '(?:' + value.source + ') ' + link + topic + '\\b|\\b' + topic + ' ' + link + '(?:' + value.source + ')';
  const pattern = new RegExp(statement, 'iu');
  return {
    subject,
    accepts: (text: string) => !questionEnd.test(text) && text.split(/[;.!?]/u).some(clause =>
      !/\b(?:not|never|neither|isn['’]t)\b/iu.test(clause) && pattern.test(tokens(clause).join(' '))),
  };
}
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

// A duration or reservation number can be part of the product description.
// Require a monetary value or an explicit statement that it is free.
function priceOf(question: string, phrase: string[]) {
  if (!/^(?:how much\b.*\b(?:costs?|charge[ds]?)|(?:what|which) (?:is |was )?(?:the )?(?:price|cost|fee|charge))\b/iu.test(question)) return;
  const subject = phrase.filter(term => !/^(?:much|costs?|charge[ds]?|price|fee|money|per)$/u.test(term) && !modifiers.has(term));
  const forms = inflections(subject);
  const item = subject.at(-1);
  return {
    subject,
    accepts: (text: string) => text.replace(cueMarks, '').split(clauseBreak).some(clause => {
      const words = tokens(clause).map(word => forms.get(word) ?? word);
      if (!item || !words.includes(item) || questionEnd.test(clause)) return false;
      if (/\b(?:is free|are free|for free|free of charge|no (?:fee|charge)|at no cost)\b/iu.test(clause)) return true;
      const value = /\p{Sc}\s*\d/u.test(clause) || words.some((word, i) =>
        currencies.has(word) && (/^\d+$/u.test(words[i - 1]) || amountWords.has(words[i - 1]) || /^\d+$/u.test(words[i + 1])));
      return value && (/\b(?:costs?|charge[ds]?|price[ds]?|fees?|pays?|paid)\b/iu.test(clause)
        || /(?:\b(?:is|are|was|were|for|at)\b|[:—–-])\s*(?:only\s*)?(?:\p{Sc}\s*\d|\d)/iu.test(clause));
    }),
  };
}

// "How did X use Y to ...?" asks for an operation on Y. Statements of
// capability alone don't establish how the effect was brought about.
function methodOf(question: string) {
  const method = question.match(/^how (?:did|does|can|should|do) (.+?) use (.+?) to (.+)/iu);
  if (!method) return;
  const actor = terms(method[1]).filter(word => !modifiers.has(word));
  const tool = terms(method[2]).filter(word => !modifiers.has(word));
  const effect = terms(method[3]).filter(word => !modifiers.has(word) && word !== 'make');
  if (!tool.length || !effect.length) return;
  const subject = [...actor, ...tool, ...effect];
  const forms = inflections(subject);
  return {
    subject,
    accepts: (text: string, preceding: string) => {
      const words = tokens(text).map(word => forms.get(word) ?? word);
      if (![...tool, ...effect].every(term => words.includes(term)) || questionEnd.test(text)) return false;
      const nearby = tokens(preceding.split(/\n\s*\n/u).at(-1) ?? '');
      const pronoun = /\b(?:he|she|they)\b/iu.test(text);
      if (!actor.every(term => words.includes(term) || (pronoun && nearby.includes(term)))) return false;
      return /\bby\s+(?:\p{L}+\s+)?\p{L}+ing\b|\b(?:when|whenever|once|after|if)\s+(?:\p{L}+\s+){1,10}(?:became|becomes?|made|makes?|turned|turns?|was|is)\b/iu.test(text);
    },
  };
}

// A narrative may contrast the eventual result with an earlier plan.
// Only count a contrast marker as a result when the subject is present
// and another part of the question anchors the same short paragraph.
function finalResult(question: string, forms: Map<string, string>) {
  const match = question.toLowerCase().match(/^how did (.+?) (finally|ultimately|eventually) (.+)/u);
  if (!match) return;
  const subject = terms(match[1]).filter(term => forms.has(term));
  const context = terms(match[3]).filter(term => forms.has(term) && !subject.includes(term));
  if (!subject.length || !context.length) return;
  return (words: string[], text: string, preceding: string) => {
    if (!subject.every(term => words.includes(term)) || questionEnd.test(text)) return;
    if (!/\b(?:instead|in the end|finally|ultimately|eventually)\b/iu.test(text)) return;
    const nearby = tokens(preceding.split(/\n\s*\n/u).at(-1) + ' ' + text);
    if (nearby.some(word => context.includes(forms.get(word) ?? word))) return match[2];
  };
}

// Require a relation tied to the object. A description of its appearance
// or owner does not establish its contents, even with perfect overlap.
function contentsOf(question: string) {
  const match = question.toLowerCase().match(/^what (?:was|were|is|are) (?:in|inside) (?:the |a |an )?(.+)/u);
  if (!match) return;
  const subject = tokens(match[1].split(/\s+(?:that|which|the|i|we|you|he|she|they)\s+/u)[0]);
  if (!subject.length) return;
  return {
    subject,
    accepts: (text: string) => !questionEnd.test(text) && text.replace(cueMarks, '').split(boundary).some(sentence => {
      const words = tokens(sentence);
      return words.some((word, i) => {
        if (word !== subject[0] || !subject.every((term, j) => words[i + j] === term)) return false;
        const next = words[i + subject.length];
        if (/^(?:contains?|contained|holds?|held)$/u.test(next)) return !!words[i + subject.length + 1];
        const prep = i - 1 - Number(/^(?:an?|the)$/u.test(words[i - 1]));
        if (!/^(?:in|inside)$/u.test(words[prep])) return false;
        return /^(?:is|are|was|were)$/u.test(next) || (prep > 1 && /^(?:is|are|was|were)$/u.test(words[prep - 1]));
      });
    }),
  };
}

// A cue, start time or advance notice isn't an elapsed time. Look for
// a length or both endpoints of a time interval in the event's own clause.
const durationRequest = /^(?:how (?:long|much time|many (?:seconds?|minutes?|hours?|days?|weeks?|months?|years?))|what (?:is|was) the duration of)\b/iu;
const timeRange = /\b\d{1,2}(?::\d{2}|\s*[ap]\.?m\.?)?\s*(?:[-–—]|to|until)\s*\d{1,2}(?::\d{2}|\s*[ap]\.?m)\b/iu;
const clauseBreak = /[;.!?。！？](?=\s|$)|\b(?:but|while|whereas|and|then)\b/iu;
const ordinal = /^(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth)$/u;
// Time since an event can be expressed as an ordinal ("on the third
// day"). Ordinary event lengths can't be inferred from that wording.
function elapsedTime(question: string) {
  const request = question.match(/^how many (\p{L}+)s after (.+?) (?:did|does|do|was|were) (.+)/iu);
  if (!request) return;
  const start = terms(request[2]);
  const event = terms(request[3]).filter(word => !modifiers.has(word) && word !== 'back');
  const named = /^\p{Lu}/u.test(request[3]);
  const subject = [...start, ...event];
  const forms = inflections(subject);
  return {
    subject,
    accepts: (text: string, preceding: string) => text.replace(cueMarks, '').split(/[;.!?](?=\s|$)/u).some(clause => {
      const words = tokens(clause).map(word => forms.get(word) ?? word);
      const context = tokens(preceding.split(/\n\s*\n/u).at(-1) ?? '');
      const pronoun = named && /\b(?:he|she|they)\b/iu.test(clause) && context.includes(event[0]);
      if (!event.every((word, i) => words.includes(word) || (i === 0 && pronoun))) return false;
      if (!start.every(word => words.includes(word) || context.includes(word))) return false;
      return words.some((word, i) => (word === request[1] || word === request[1] + 's')
        && (ordinal.test(words[i - 1]) || ((amountWords.has(words[i - 1]) || /^\d+$/u.test(words[i - 1]))
          && /^(?:after|afterwards|later)$/u.test(words[i + 1]))));
    }),
  };
}
function durationOf(question: string) {
  if (!durationRequest.test(question)) return;
  const elapsed = elapsedTime(question);
  if (elapsed) return elapsed;
  const subject = terms(question.replace(durationRequest, '')).filter(word =>
    !modifiers.has(word) && !/^(?:last|take|will|must|need|want|wants|wanted)$/u.test(word));
  const forms = inflections(subject);
  const unit = question.match(/^how many (\p{L}+)/iu)?.[1].toLowerCase();
  const normalize = (text: string) => tokens(text).map(word => forms.get(word) ?? word);
  const accepts = (text: string) => {
    // Only an immediate answer beginning with a quantity can inherit a
    // topic from a question. Keep the speaker attribution out of the topic.
    const prompt = unit && text.match(/^(.*?\bhow many (\p{L}+)[^?]*\?)["”]?\s*(?:(?:said|asked)\b[^.!?]{0,120}\.\s*)?(?=["“])/isu);
    const context = prompt && prompt[2].toLowerCase() === unit ? normalize(prompt[1]) : [];
    const answer = context.length && prompt ? text.slice(prompt[0].length) : text;
    return answer.replace(cueMarks, '').split(clauseBreak).some((clause, i) => {
      const words = normalize(clause);
      if (!subject.every(term => words.includes(term) || context.includes(term) || (term === 'stay' && words.includes('leave')))) return false;
      if (context.length && (i || !subject.some(term => words.includes(term)))) return false;
      if (timeRange.test(clause)) return true;
      return words.some((word, index) => {
        if (!/^(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)$/u.test(word)) return false;
        const amount = words[index - 1];
        if (!/^(?:\d+|an?|half)$/u.test(amount) && !amountWords.has(amount)) return false;
        let start = index - 1;
        while (start > 0 && amountWords.has(words[start - 1])) start--;
        if (context.length && (start || word.replace(/s$/u, '') !== unit?.replace(/s$/u, ''))) return false;
        if (/^(?:in|within|after|before|every)$/u.test(words[start - 1])) return false;
        return words[start - 1] === 'for'
          || !/^(?:before|after|later|early|earlier|late|ago|prior|away|ahead|notice)$/u.test(words[index + 1]);
      });
    });
  };
  return { subject, accepts };
}

// For a physical measurement, a quantity must belong to the right family
// of units and be attached to the topic. Cue times and batch numbers are
// especially common distractors in transcripts and instructions.
function measurementOf(question: string, phrase: string[]) {
  const property = question.match(/^(?:how |(?:at |to )?(?:what|which) (?:(?:is |was )?(?:the )?))(wide|width|tall|height|deep|depth|thick|thickness|distance|far|temperature|hot|cold|weight|heavy|mass|volume|capacity|amount|quantity)\b/iu)?.[1].toLowerCase();
  const requested = question.match(/^how much (.+?)(?=\s+(?:do|does|did|is|was|will|must|can|should|would|for|per|in)\b|[?？]?$)/iu);
  if (!property && !requested) return;
  const subject = phrase.filter(term => term !== property && term !== 'much' && term !== 'weigh' && !modifiers.has(term));
  const item = requested ? terms(requested[1]).filter(term => subject.includes(term)) : [];
  const forms = inflections(subject);
  const thermal = /^(?:temperature|hot|cold)$/u.test(property ?? '');
  const distance = /^(?:wide|width|tall|height|deep|depth|thick|thickness|distance|far)$/u.test(property ?? '');
  const axes = [['wide', 'width'], ['tall', 'height', 'high'], ['deep', 'depth'], ['thick', 'thickness'], ['distance', 'far', 'away'], ['long', 'length']];
  const axis = axes.find(group => group.includes(property ?? ''));
  const lengthUnits = /^(?:[cmk]?m|mm|(?:milli|centi|kilo)?met(?:er|re)s?|feet|foot|ft|inch(?:es)?|yards?|miles?)$/u;
  const massUnits = /^(?:[mk]?g|(?:kilo|milli)?gram(?:me)?s?|kilos?|pounds?|lbs?|ounces?|oz|tonnes?|tons?)$/u;
  const volumeUnits = /^(?:ml|cl|l|(?:milli|centi)?lit(?:er|re)s?|gallons?|cups?|pints?|tablespoons?|teaspoons?)$/u;
  return {
    subject,
    accepts: (text: string) => text.replace(cueMarks, '').split(clauseBreak).some(clause => {
      const words = tokens(clause).map(word => forms.get(word) ?? word);
      if (!item.every(term => words.includes(term)) || !subject.some(term => words.includes(term))) return false;
      return words.some((word, i) => {
        if (!/^\d+$/u.test(word) && !amountWords.has(word) && word !== 'zero' && word !== 'half') return false;
        const unit = words[i + 1];
        if (thermal) return /^(?:degrees?|celsius|fahrenheit|kelvin|[cfk])$/u.test(unit) || /\d\s*°/u.test(clause);
        if (distance) {
          const direction = axes.find(group => group.includes(words[i + 2]));
          return lengthUnits.test(unit) && (!direction || direction === axis);
        }
        if (/^(?:weight|heavy|mass)$/u.test(property ?? '')) return massUnits.test(unit);
        if (/^(?:volume|capacity)$/u.test(property ?? '')) return volumeUnits.test(unit);
        if (!massUnits.test(unit) && !volumeUnits.test(unit) && !lengthUnits.test(unit) && unit !== 'percent') return false;
        return !item.length || words.slice(Math.max(0, i - 5), i + 6).includes(item.at(-1)!);
      });
    }),
  };
}

// Keep an activity and its object together. Instructions about wearing
// something at a location do not establish where to purchase it.
function requestedPlace(question: string, forms: Map<string, string>) {
  if (!/^where\b/iu.test(question)) return;
  const direct = question.match(/^[Ww]here (?:can|could|should|must|do|does|did|are|will|would) (?:[Ii]|we|you|they|he|she|the \p{L}+|(\p{L}[\p{L}’'-]*(?: \p{Lu}[\p{L}’'-]*){0,3})) (?:suggest |recommend )?(\p{L}+)\s+(.+)/u);
  const actor = tokens(direct?.[1] ?? '');
  const verb = direct?.[2].toLowerCase();
  const action = verb && !modifiers.has(verb) ? verb : undefined;
  // "Parcels I'm sending to the fair" describes both the object and
  // its purpose. A source may put the event in the heading instead.
  const target = direct?.[3].toLowerCase();
  const relative = target?.match(/^(.+?) (?:i['’]m|we['’]re|i am|we are) (\p{L}+ing) (?:to|for) (.+)$/u);
  const item = relative ? relative[1] + ' ' + relative[2] : target;
  const object = action && item ? terms(item.split(/(?:^|\s+)(?:for|after|before|if|when|unless|during|instead of)\s+/u)[0])
    .filter(term => !modifiers.has(term)) : [];
  // An action such as "find" can also be a generic search instruction
  // and therefore absent from the ranking vocabulary.
  const verbForms = action && !forms.has(action) ? inflections([action]) : undefined;
  if (action === 'go') {
    for (const word of ['depart', 'departed', 'travel', 'travelled', 'traveled']) forms.set(word, action);
  }
  // A completed item can be identified simply by its head noun in a
  // submission instruction. Keep topic qualifiers unless the source
  // itself establishes them elsewhere in the same document.
  const submission = object[0] === 'completed' && object.length > 1;
  const required = submission ? object.slice(-1) : object;
  const excluded = terms(question.split(/\binstead of\b/iu)[1] ?? '');
  if (action === 'buy' || action === 'purchase') {
    for (const word of ['buy', 'bought', 'purchase', 'purchased', 'sold', 'sells', 'sell']) forms.set(word, action);
  }
  const placement = object.length && action && /^(?:leave|put|place)$/u.test(action) ? action : undefined;
  if (placement) {
    for (const word of ['leave', 'left', 'put', 'place', 'placed']) if (!forms.has(word)) forms.set(word, placement);
  }
  const normalize = placement
    ? (text: string) => text.replace(/\bdrop(?:ped|s)?\s+off\b/giu, placement)
    : (text: string) => text;
  const supports = (text: string, preceding: string) => normalize(text).replace(cueMarks, '').split(clauseBreak).some(clause => {
    const words = tokens(clause).map(word => forms.get(word) ?? verbForms?.get(word) ?? word);
    if (action && !words.includes(action) && !(action === 'return' && words.includes('leave'))) return false;
    if (action && actor.length) {
      const before = words.slice(0, words.indexOf(action));
      while (/^(?:i|we|let|s|can|could|did|will|had|has|\p{L}+ly)$/u.test(before.at(-1) ?? '')) before.pop();
      if (!actor.every((name, i) => name === before[before.length - actor.length + i])) return false;
    }
    if (!required.every(term => words.includes(term))) return false;
    if (submission && !object.slice(1, -1).every(term => words.includes(term) || tokens(preceding).includes(term))) return false;
    if (/\b(?:not|never|cannot|nowhere|don['’]t|can['’]t)\b/iu.test(clause)) return false;
    if (/\b(?:online|upstairs|downstairs|indoors|outdoors)\b/iu.test(clause)) return true;
    return words.some((word, index) => {
      if (!/^(?:at|on|by|in|near|beside|behind|under|outside|inside|from|to|into|towards?|across|opposite|between)$/u.test(word)) return false;
      const next = words[index + 1];
      if (excluded.length && excluded.every((term, i) => words[index + 1 + Number(next === 'the') + i] === term)) return false;
      if (!next || amountWords.has(next) || /^(?:\d+|noon|midnight|dawn|dusk|night|first|last|next|every|today|tomorrow|yesterday|once|least|most|time|advance|pairs|bulk|stock|order|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/u.test(next)) return false;
      if (word === 'to' && !/^(?:an?|the|our|your|my)$/u.test(next) && !destination.test(clause)) return false;
      return !/^(?:the|an?)$/u.test(next) || !/^(?:morning|afternoon|evening|weekend|end|start|same|time)$/u.test(words[index + 2]);
    });
  });
  return { object: required, supports, normalize, context: terms(relative?.[3] ?? '') };
}

// "Which X will ...?" can ask for the actor or for an object used by
// someone else. Require a description of X or a name in the relevant
// grammatical position. Neither a speaker label nor the topic suffices.
function requestedEntity(question: string, phrase: string[]) {
  const kind = question.match(/^(?:in|under|for) (?:what|which) (?:kind|type|sort) of (\p{L}+)\b/iu);
  const request = question.match(/^(?:which|what) (\p{L}+(?: \p{L}+)?) (will|would|can|could|should|must|do|does|did) (.+)/iu);
  const category = tokens(kind?.[1] ?? request?.[1] ?? '').at(-1);
  if (!category) return;
  if (!phrase.includes(category) || /^(?:day|week|month|year|date|time|season|way|colou?r|shade|hue)$/u.test(category)) return;
  const auxiliary = request?.[2].toLowerCase() ?? '';
  const clause = tokens(request?.[3] ?? '');
  const tool = clause.includes('use');
  if (!tool && /^(?:do|does|did)$/u.test(auxiliary)) return;
  const subject = phrase.filter(term => term !== auxiliary && !modifiers.has(term)
    && !(kind && /^(?:kind|type|sort|under|being)$/u.test(term)));
  const forms = inflections(subject);
  const action = tool ? 'use' : clause[0] ?? '';
  const subjectQuestion = !tool && forms.has(action) && !/^(?:the|an?|they|we|i|you|he|she|it)$/u.test(action);
  return {
    subject,
    accepts: (text: string) => text.replace(cueMarks, '').split(boundary).some(sentence => {
      const statement = sentence.trim().replace(/^\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){0,3}:\s*/u, '');
      if (/\b(?:unknown|undecided|unnamed|unspecified|not|never|cannot)\b/iu.test(statement)) return false;
      const parts = statement.match(/[\p{L}\p{N}]+/gu) ?? [];
      const words = parts.map(word => forms.get(word.toLowerCase()) ?? word.toLowerCase());
      const verb = words.indexOf(action);
      if ((tool || subjectQuestion) && verb < 0) return false;
      const named = (i: number) => !!parts[i] && /^\p{Lu}/u.test(parts[i])
        && !ignored.has(words[i]) && !modifiers.has(words[i]) && !forms.has(words[i]);
      if (tool && named(verb + 1)) return true;
      if (subjectQuestion && (named(verb - 1) || (words[verb - 1] === auxiliary && named(verb - 2))
        || (words[verb + 1] === 'by' && named(verb + 2)))) return true;
      const index = words.indexOf(category);
      if (index < 0 || (tool && index <= verb) || (subjectQuestion && index > verb)) return false;
      const qualifier = words[index - 1];
      return (qualifier && !ignored.has(qualifier) && !modifiers.has(qualifier) && !forms.has(qualifier))
        || (/^(?:named|called|is|was)$/u.test(words[index + 1]) && named(index + 2));
    }),
  };
}

// Separate the requested fact from the subject. An announcement can match
// every word of an event's name without identifying who won it. Likewise,
// terms about money or a transcript timestamp cannot establish a wage.
function requestedFact(question: string, phrase: string[]) {
  const price = priceOf(question, phrase);
  if (price) return price;
  const method = methodOf(question);
  if (method) return method;
  const duration = durationOf(question);
  if (duration) return duration;
  const contents = contentsOf(question);
  if (contents) return contents;
  if (/^(?:at )?(?:what|which) (?:time|hour)\b/iu.test(question)) {
    const subject = phrase.filter(word => word !== 'time' && word !== 'hour' && !modifiers.has(word));
    const forms = inflections(subject);
    // The clock must refer to the requested event, not the cue position
    // or the schedule of another activity in a neighbouring sentence.
    return {
      subject,
      accepts: (text: string) => text.replace(cueMarks, '').split(boundary).some(sentence => {
        const words = tokens(sentence).map(word => forms.get(word) ?? word);
        if (!subject.every(term => words.includes(term))) return false;
        return /\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b(?:1[0-2]|0?[1-9])\s*(?:[ap]\.?m|o['’]clock)\b|\b(?:noon|midnight)\b/iu.test(sentence)
          || words.some((word, i) => word === 'at' && amountWords.has(words[i + 1]));
      }),
    };
  }
  if (/^(?:how old|(?:at )?(?:what|which) (?:(?:is|was) the )?(?:(?:exact|minimum|maximum|required) )*age)\b/iu.test(question)) {
    const role = question.match(/\b(?:becom(?:e|ing)|as) (?:an? |the )?(\p{L}+)\b/iu)?.[1].toLowerCase();
    return {
      subject: role ? [role] : phrase.filter(word => !/^(?:age|old|exact|minimum|maximum|required)$/u.test(word)),
      accepts: (text: string) => {
        const words = tokens(text.replace(cueMarks, ''));
        return words.some((word, i) => (/^\d+$/u.test(word) || amountWords.has(word))
          && (!role || words.slice(Math.max(0, i - 8), i + 9).includes(role))
          && (words[i - 1] === 'aged' || words[i - 1] === 'age'
            || (words[i - 1] === 'of' && words[i - 2] === 'age')
            || (/^(?:years?|months?)$/u.test(words[i + 1]) && (words[i + 2] === 'old'
              || (words[i + 2] === 'of' && words[i + 3] === 'age')))));
      },
    };
  }
  if (/^(?:what|which) (?:is|are|was|were) the names? of\b/iu.test(question)) {
    const subject = phrase.filter(word => !/^names?$/u.test(word));
    const size = listCounts.indexOf(subject[0]) + 2;
    const category = subject.slice(1).join(' ');
    const enumeration = size >= 2 && category
      ? new RegExp('^\\s*[:—–,-]\\s*\\p{Lu}[\\p{L}’-]+(?:\\s*(?:,\\s*(?:and\\s+)?|\\s+and\\s+)\\p{Lu}[\\p{L}’-]+){' + (size - 1) + '}', 'u')
      : undefined;
    return {
      subject,
      accepts: (text: string) => /\b(?:[Nn]amed|[Cc]alled|[Nn]ames? (?:is|are|was|were))\s+["“‘']?\p{Lu}[\p{L}’-]+/u.test(text)
        || (!!enumeration && text.toLowerCase().includes(category)
          && enumeration.test(text.slice(text.toLowerCase().indexOf(category) + category.length))),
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
  return measurementOf(question, phrase) ?? requestedEntity(question, phrase);
}

// Recognise numbered list requests independently of literal quantities in a
// source. A list can name its members without repeating the category or count.
const listCounts = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
function requestedList(question: string) {
  const request = question.toLowerCase().match(/^(?:what|which|name|list)\s+(\w+)\s+(\p{L}+)\b.*\b(?:for|as|during|at|in|on|under)\s+(.+)$/u);
  if (!request) return;
  const size = /^[2-9]$/u.test(request[1]) ? Number(request[1]) : listCounts.indexOf(request[1]) + 2;
  const context = terms(request[3]);
  const category = question.toLowerCase().match(/\b(?:kinds|types|forms|sorts) of (\p{L}+)\b.*\b(?:allow|permit|admit)(?:s|ted|ed)?\b/u)?.[1];
  if (size >= 2 && context.length) return { size, context, label: [request[1], request[2]], category };
}

function hasList(excerpt: string, size: number, context: string[]) {
  const words = [...excerpt.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].filter(match => !ignored.has(match[0]));
  const at = words.findIndex((_, i) => context.every((word, offset) => words[i + offset]?.[0] === word));
  if (at === -1) return false;
  const last = words[at + context.length - 1];
  const tail = excerpt.slice(last.index + last[0].length).toLowerCase();
  const clause = tail.replace(/^\s*[:–—-]?\s*/u, '').split(/[;:.!?]/u, 1)[0];
  return countItems(clause, size);
}

// In an exclusive assertion the list precedes its label, as in
// "soup and fruit are the only foods allowed in the cabin".
function permittedItems(text: string, category: string, size: number, setting: string) {
  const parts = text.toLowerCase().split(/\s+(?:are|were)\s+the\s+only\s+/u);
  if (parts.length !== 2 || questionEnd.test(text)) return false;
  const predicate = parts[1].split(/[.!?;,]|\b(?:but|and)\b/u, 1)[0];
  const words = tokens(predicate);
  if (words[0] !== category || !words.includes(setting) || !/\b(?:permitted|allowed|admitted)\b/u.test(predicate)
    || /\b(?:not|never|neither)\b/u.test(predicate)) return false;
  const items = parts[0].split(/[:;.!?]|\bthat\b/u).at(-1)!.trim();
  return countItems(items, size);
}

function countItems(clause: string, size: number) {
  if (!/\band\b/u.test(clause)) return false;
  const items = clause.split(/\s*,\s*(?:and\s+)?|\s+and\s+/u);
  return items.length === size && items.every((item, i) => {
    const length = tokens(item).length;
    return length > 0 && length <= (i === 0 ? 8 : 5);
  });
}

type Span = { from: number; to: number; start: number; end: number; response?: boolean };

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
      if (!line.trim() || /^\s*\*{3,}\s*(?:start|end)\s+of\b.*\*{3,}\s*$/iu.test(line)) {
        start = end + 1;
        from = index + 1;
      } else {
        for (const stop of line.matchAll(boundary)) {
          const to = stop.index + stop[0].length;
          if (abbreviation.test(line.slice(Math.max(0, to - 10), to))) continue;
          // A relative clause can identify a quoted exclamation or question.
          if (/[”"]$/u.test(stop[0]) && /^\s*which\b/u.test(line.slice(to) || lines[index + 1] || '')) continue;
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

// A numbered heading is a locator, not the requested quotation. Accept a
// quoted or standalone heading only when its text follows inside the excerpt.
function requestedSection(question: string) {
  const label = question.match(/^(?:can you |please )?quote (?:the )?(\p{L}+) (\d+|\p{L}+(?:-\p{L}+)?)\b/iu);
  if (!label) return;
  const number = tokens(label[2]);
  if (!number.every(word => /^\d+$/u.test(word) || amountWords.has(word))) return;
  const name = '(?:^|[“‘"])\\s*' + label[1] + '\\s+' + number.join('[- ]');
  const heading = new RegExp(name + '[.:]?\\s*$', 'iu');
  const statement = new RegExp(name + '(?:[.:—–-]|\\r?\\n)\\s*[^”"!?]*\\p{L}', 'iu');
  return { subject: tokens(label[1] + ' ' + label[2]), heading, accepts: (text: string) => statement.test(text) };
}

// Direct quotations can contain several sentences. Keep their attribution
// attached, but never join separate paragraphs or unbounded strings.
function* speechSpans(spans: Iterable<Span>, text: string, heading?: RegExp): Generator<Span> {
  let open: { span: Span; closing: string } | undefined;
  for (const span of spans) {
    const part = text.slice(span.start, span.end);
    if (open && (span.from > open.span.to + 1 || span.end - open.span.start > 1200)) open = undefined;
    if (open) {
      open.span = { ...open.span, end: span.end, to: span.to };
      if (!part.includes(open.closing)) continue;
      yield open.span;
      open = undefined;
      continue;
    }
    const mark = part.match(/(?:^|\s)(“[^”]*|"[^"]*|‘[^’]*)$/u)?.[1][0];
    if (mark) open = { span, closing: mark === '“' ? '”' : mark === '‘' ? '’' : '"' };
    else if (heading?.test(part.trim())) open = { span, closing: '' };
    else yield span;
  }
}

function requestedSpeech(question: string) {
  const response = question.match(/^(?:can you |please )?quote (?:the )?([\p{L} -]+)['’]s (?:full )?(?:reply|response|answer) when (?:the )?(.+?) asks? (.+)/iu);
  const request = response ?? question.match(/^(?:can you |please )?quote (?:the )?([\p{L} -]+)['’]s (?:words?|remarks?) (?:about|on) (.+)/iu)
    ?? question.match(/^(?:can you |please )?quote what (?:the )?([\p{L} -]+) (?:said|says|wrote) (?:about|on) (.+)/iu);
  if (!request) return;
  const speaker = tokens(request[1]).join('\\s+');
  const topic = terms((response?.[3] ?? request[2]).replace(/^being\s+/iu, '')).filter(word => !modifiers.has(word));
  const asker = response && tokens(response[2]);
  if (!speaker || !topic.length) return;
  const forms = inflections(topic);
  const mentions = (text: string) => {
    const words = tokens(text).map(word => forms.get(word) ?? word);
    return topic.every(word => words.includes(word));
  };
  // The speaker expression is built only from letter and number tokens.
  const label = new RegExp('^\\s*' + speaker + '\\s*:\\s*', 'iu');
  const verb = '(?:say|says|said|ask|asked|replied|answered|exclaimed|cried|shouted|whispered|wrote|added)';
  const attribution = '(?:\\b' + speaker + '\\s+' + verb + '|\\b' + verb + '\\s+(?:the\\s+)?' + speaker + ')\\b';
  const before = new RegExp(attribution + '(?:\\s+to\\s+\\p{L}+)?\\s*[:,—-]?\\s*$', 'iu');
  const after = new RegExp('^\\s*[,—-]?\\s*(?:the\\s+)?' + attribution, 'iu');
  return {
    subject: response ? tokens(request[1]) : [...tokens(request[1]), ...topic],
    accepts: (text: string, preceding: string) => {
      const statement = text.replace(cueStart, '');
      // A reply need not repeat the question. Require its speaker and an
      // immediately preceding prompt with the named interlocutor and topic.
      if (asker) {
        const prompt = preceding.trim().split(/\n\s*\n/u).at(-1) || '';
        const asked = prompt.match(/[“"]([^”"]+\?)[”"](?:\s+[^.!?]{1,60}\.)?$/u);
        if (!asked || !mentions(asked[1])) return false;
        const speaker = tokens(prompt.replace(asked[1], ''));
        if (!asker.every(word => speaker.includes(word))) return false;
      }
      if (label.test(statement)) return asker ? !!statement.replace(label, '').trim() : mentions(statement.replace(label, ''));
      for (const quote of statement.matchAll(/“[^”]+”|"[^"]+"|‘[^’]+’/gu)) {
        if ((asker || mentions(quote[0])) && (before.test(statement.slice(0, quote.index))
          || after.test(statement.slice(quote.index + quote[0].length)))) return true;
      }
      return false;
    },
  };
}

// Dialogue sometimes repeats a question for clarification before giving
// the answer. Preserve all the intervening words and source coordinates.
function* withDialogue(spans: Iterable<Span>, text: string, role?: string, prompt?: 'why' | 'duration'): Generator<Span> {
  let previous: Span | undefined;
  let question: Span | undefined;
  let exchange: Span | undefined;
  let attribution: Span | undefined;
  for (const span of spans) {
    const line = text.slice(span.start, span.end);
    const prior = previous;
    previous = span;
    // In printed dialogue an attribution can precede several short sentences.
    // Keep the whole turn when the reason and the claim are separated.
    if (prompt === 'why' && prior) {
      if (span.from > prior.to + 1) attribution = undefined;
      else if (/^\s*["“]/u.test(line) && /^\s*(?:said|replied|answered|explained)\b/iu.test(text.slice(prior.start, prior.end))) {
        attribution = prior;
      }
      if (attribution && span.end - attribution.start > 1200) attribution = undefined;
      if (attribution && /[”"]\s*$/u.test(line)) {
        const turn = text.slice(attribution.start, span.end);
        if (causalLink.test(turn) || /\b(?:but|yet|however)\b/iu.test(turn)) {
          yield { ...span, start: attribution.start, from: attribution.from, response: true };
        }
        attribution = undefined;
      }
    }
    if (questionEnd.test(line)) {
      exchange = undefined;
      if (prior && span.from - prior.to <= 2 && clarification.test(line)) {
        // A short clarification may refer to someone just introduced by
        // name and role. The reply alone can omit the name entirely.
        const intro = text.slice(prior.start, prior.end);
        if (question || (role && tokens(intro).includes(role))) exchange = prior;
      }
      question = span;
    } else {
      // In dialogue the topic may only appear in the question. Keep one
      // short attribution between a matching prompt and the quoted answer.
      if (prompt && question && prior && span.from - prior.to <= 2 && span.end - question.start <= 1200
        && (prompt === 'why' ? /\bwhy\b/iu : /\bhow many\b/iu).test(text.slice(question.start, question.end))) {
        if (prior === question && line.length < 160 && /\b(?:said|asked|answered|replied)\b/iu.test(line) && !/["“]/u.test(line)) {
          yield span;
          continue;
        }
        if (/["“]/u.test(line) && (prompt === 'duration' || causalLink.test(line)
          || /\bif\b[^.!?]*\b(?:would|could|should|will|must)\b/iu.test(line))) {
          yield { ...span, start: question.start, from: question.from, response: true };
          exchange = question = undefined;
          continue;
        }
      }
      if (exchange && question && span.from === question.to && /^\s*(?:he|she|they) (?:said|asked)\.$/iu.test(line)) {
        yield span;
        continue;
      }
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

// A single citation can illustrate a comparison, but cannot verify both sides.
function asksAcrossSources(question: string, sources: ReadonlyArray<PassageSource>) {
  if (/\b(?:both|each|two|all) (?:the )?(?:books|sources|documents|texts|articles|videos)\b/iu.test(question)) return true;
  if (sources.length < 2 || !/\b(?:and|each|both|compare|versus|vs)\b/iu.test(question)) return false;
  // A single passage cannot certify two independent requests across a notebook.
  if (/,\s*and\s+(?:who|what|when|where|why|which|how)\b/iu.test(question)) return true;
  const words = ' ' + tokens(question).join(' ') + ' ';
  const titles = sources.map(source => tokens(source.title).join(' ').replace(/^the /u, ''));
  return new Set(titles.filter(title => title && words.includes(' ' + title + ' '))).size > 1;
}

// A speaker's name can be common throughout a book. When a proposal is
// stated in the first person, look for its distinctive topic and a concrete
// continuation. A reference to the person elsewhere is insufficient.
function requestedProposal(question: string, counts: Map<string, number>) {
  const request = question.toLowerCase().match(/^what (?:did|does|do) (.+?) (?:suggest|recommend|propose|plan) (for|about|as) (?:an? |the )?(\p{L}+)\b/u);
  if (!request) return;
  const [, actor, prep, topic] = request;
  if (!counts.has(topic)) return;
  const speaker = terms(actor).filter(word => !modifiers.has(word));
  const statement = new RegExp('\\b' + prep + '\\s+(?:an?\\s+|the\\s+)?' + topic
    + '\\s+(?:we|i)\\s+(?:will|shall|would|suggest|recommend|propose)\\s+(?!not\\b|never\\b)\\p{L}+\\s+\\p{L}+', 'iu');
  return { topic, speaker, statement };
}

// A passive question needs the action and its recipient together. Keep a
// relative clause in the search terms, but outside the recipient phrase.
function requestedPassive(question: string, forms: Map<string, string>) {
  const request = question.toLowerCase().match(/^what (?:was|were|is|are) (\p{L}{3,}ed) (?:in|into|on|onto|to|with|from) (.+)/u);
  if (!request || !forms.has(request[1])) return;
  const action = request[1];
  // Older prose also uses the productive verbal prefix be-.
  forms.set('be' + action, action);
  const recipient = terms(request[2].split(/\b(?:that|which|who|when|during|after|before)\b/u, 1)[0])
    .filter(term => forms.has(term));
  return (line: string, current: string[]) => current.includes(action) && !questionEnd.test(line)
    && !/\b(?:not|never|nothing|wasn['’]t|weren['’]t)\s+(?:(?:was|were|is|are)\s+)?\w*ed\b/iu.test(line)
    && recipient.every(term => current.includes(term))
    && current.some(term => !modifiers.has(term) && !forms.has(term));
}

export type GuestMatch = { kind: 'match' | 'related'; citation: Citation } | { kind: 'absent'; citation?: undefined };

export function findGuestMatch(question: string, sources: ReadonlyArray<PassageSource>): GuestMatch {
  const { supported, related } = rankPassages(question, sources, 1, true);
  if (supported[0]) return { kind: 'match', citation: supported[0] };
  return related ? { kind: 'related', citation: related } : { kind: 'absent' };
}

export function findGuestPassage(question: string, sources: ReadonlyArray<PassageSource>): Citation | undefined {
  return findGuestPassages(question, sources, 1)[0];
}

// A local reranker can inspect several grounded candidates. Bound the pool
// and keep only short excerpts, never copies of entire notebooks.
export function findGuestPassages(input: string, sources: ReadonlyArray<PassageSource>, limit = 5): Citation[] {
  return rankPassages(input, sources, limit, false).supported;
}

function rankPassages(input: string, sources: ReadonlyArray<PassageSource>, limit: number, includeRelated: boolean):
  { supported: Citation[]; related?: Citation } {
  const capacity = Math.min(20, Math.floor(limit));
  if (!(capacity > 0)) return { supported: [] };
  // Attribution is supporting context. The author is often unnamed in
  // their own answer, especially in transcripts and printed dialogue.
  const attribution = input.trim().match(/^according to ([^,?]+),\s*|,?\s+according to ([^,?]+)[?？]?$/iu)
    ?? input.trim().match(/\s+(?:in|from) the (?:story|tale|account|myth|legend|book|chapter|report|interview) of (\p{Lu}[\p{L}’'-]*(?:\s+\p{Lu}[\p{L}’'-]*){0,3})[?？]?$/u);
  const acrossSources = asksAcrossSources(input, sources);
  // In a comparison use the question itself, not a list of titles before it.
  const requestText = acrossSources ? input.trim().replace(/^.+?,\s*(?=(?:what|where|which|why|when|who|how)\b)/iu, '')
    .replace(/\beach\s+/giu, '') : attribution ? input.trim().replace(attribution[0], '') : input.trim();
  const question = requestText.replace(/^(what|who|where|when|how|why)['’]s\b/iu, '$1 is')
    .replace(/['’]re\b/giu, ' are').replace(/['’]s\b/gu, '')
    .replace(/\bwrite down\b/giu, 'write')
    .replace(/\b(?:don['’]t|can['’]t|do not|can not) (recognise|recognize|identify)\b/giu, 'cannot $1');
  const attribute = question.trim().match(/^(?:in\s+)?(?:what|which)\s+(colou?r|shade|hue|city|town|village|country|province)\b/iu);
  const evidence = attribute && (/^(?:colou?r|shade|hue)$/iu.test(attribute[1]) ? colourValue : placeValue);
  const colourChange = evidence === colourValue
    && question.match(/\bdid\b.+?\b(make|paint|dye|turn|colou?r)\s+(.+?)(?: in .+)?[?？]?$/iu);
  const list = requestedList(question.trim());
  // A mistaken identification names alternatives before correcting them.
  // The count describes those alternatives, not the final identification.
  const mistaken = list?.size === 2 && question.match(/\bmistake (?:an? |the )?(\p{L}+) for\b/iu)?.[1].toLowerCase();
  // Keep topic words together even when a question introduces a speaker.
  const topic = question.match(/\b(?:say|says|said|write|writes|wrote) about (.+)/iu)?.[1];
  // In a passive count question the item is the topic. Keep its words
  // together so "blue trays" cannot match "blue lids and green trays".
  const counted = question.trim().match(/^how many\s+(.+?)\s+(?:were|was)\s+(.+)$/iu);
  const subject = counted ? terms(counted[1]) : [];
  const count = question.match(/^how many\s+(.+?)(?=\s+(?:are|is|were|was|do|does|did|can|have|has|had|in|of|on|for|\p{L}+ed\s+(?:a|an|the))\b|[?？]?$)/iu);
  const item = count && !durationRequest.test(question) ? terms(count[1]) : [];
  const subjectQuestion = attribute ? question.trim().slice(attribute[0].length)
    .replace(/\s+in (?:the |\p{L}+ )?(?:example|illustration|story|account)[?？]?$/iu, '').replace(/\bactually\b/iu, '').replace(/['’]s\b/giu, '') : question;
  // A numbered category before an auxiliary expresses the desired answer
  // format. The evidence may list the items without repeating that category.
  const request = subjectQuestion.trim().replace(/^(?:what|which)\s+(\w+)\s+\p{L}+\s+(?=did|do|does|have|has)\b/iu,
    (prefix, count: string) => listCounts.includes(count.toLowerCase()) || /^[2-9]$/u.test(count) ? '' : prefix);
  const enumerated = request !== subjectQuestion.trim();
  // Keep "next to" as a single spatial relation. An unrelated "next"
  // in a previous caption must not move the citation to the earlier cue.
  const spatial = /\b(?:next to|beside)\b/iu.test(request);
  const normalise = (text: string) => spatial ? text.replace(/\bnext\s+to\b/giu, 'beside') : text;
  // Degree modifiers can drown out the topic in a long source. Preserve
  // actual requests for quantities ("how much", "how many").
  const rawPhrase = terms(normalise(topic || (counted ? counted[1] + ' ' + counted[2] : request))
    .replace(/\b(?:too|so|very)\s+(?:much|many)\b/giu, ' '));
  const speech = requestedSpeech(requestText);
  const section = requestedSection(requestText);
  const predicate = requestedRelation(question);
  const meaningRequest = requestedDefinition(question);
  const direct = speech ?? section ?? requestedName(requestText) ?? requestedOrigin(question) ?? predicate ?? meaningRequest;
  const fact = direct ?? requestedFact(question, rawPhrase);
  const object = !fact ? requestedObject(question) : undefined;
  const meaning = rawPhrase.find(word => ['call', 'mean', 'define', 'label', 'describe'].includes(word));
  const focus = meaning && rawPhrase.filter(word => word !== meaning).at(-1);
  const keywords = (fact?.subject ?? rawPhrase).filter(word => !modifiers.has(word));
  const identity = requestedIdentity(question);
  const need = question.match(/^why (?:do|does|did) .+? need (?:an? |the )?(\p{L}+)(?:\s+in\b|[?？]?$)/iu)?.[1].toLowerCase();
  const reported = question.match(/^why (?:do|does|did) (?:the )?[\p{L} -]+? (?:say|think|argue|believe) (?:that )?(.+)/iu);
  const claim = reported ? terms(reported[1]).filter(term => !modifiers.has(term)) : [];
  const role = question.match(/^(?:which|what)\s+(\p{L}+)\b/iu)?.[1].toLowerCase();
  const phrase = fact || identity || keywords.length >= (attribute ? 1 : 2) ? keywords : rawPhrase;
  const speaker = topic ? terms(question.split(/\b(?:say|says|said|write|writes|wrote) about /iu)[0])
    : attribution ? terms(attribution[1] || attribution[2]) : [];
  const query = [...new Set(list && enumerated ? [...list.label, ...phrase] : phrase)];
  if (!query.length) return { supported: [] };
  // A property query must establish the property, even when the subject is
  // described in detail. Passive action queries can omit the category.
  const property = !fact && !attribute && !/\b\w+ed\s+to\b/iu.test(question)
    && question.trim().match(/^(?:what|which)\s+(\p{L}+)\s+(?:is|are|was|were)\s+(?:a|an|the)\b/iu)?.[1].toLowerCase();
  const nominal = !fact && /^(?:what|which)\s+(?:is|are|was|were)\s+the\s+\p{L}+\s+of\b/iu.test(question);
  // Identify the requested object before its contextual qualifiers. A date
  // or location in the question cannot substitute for a missing field.
  const head = !fact && !object && question.match(/^(?:what|which)\s+(?:is|are|was|were)\s+the\s+(.+?)\s+(?:of|for|at|in|on|from|during)\s+\S/iu);
  // A direct request for a property of an object needs both. A broad
  // category question ("what kind of ...") can be answered by an example.
  const qualifier = !attribute && !direct && question.match(/^(?:what|which)\s+(?!kind\b|type\b|sort\b|\p{L}+s\b)(\p{L}+)\s+of\s+(?:the\s+)?(\p{L}+)/iu);
  const requiredField = qualifier ? terms(qualifier[1] + ' ' + qualifier[2]).filter(term => query.includes(term)) : [];
  const field = head ? terms(head[1]).filter(term => query.includes(term)) : [];
  const why = /^why\b/iu.test(question);
  const prompt = why ? 'why' : durationRequest.test(question) && /^how many\b/iu.test(question) ? 'duration' : undefined;
  const route = /^where\b.*\b(?:go|went|gone|going|travel|move|return|depart)\b/iu.test(question);
  // In "During ..., what ...?" the setting supports the search, but the
  // words the learner asks about should carry more weight than the setting.
  const focusClause = question.match(/,\s*(?:what|where|which|why|when|who|how)\b(.+)/iu);
  const focusTerms = focusClause ? terms(focusClause[1]).filter(term => query.includes(term)) : [];
  const forms = inflections(query);
  const passive = requestedPassive(question, forms);
  if (object) for (const form of object.variants) if (!forms.has(form)) forms.set(form, object.verb);
  const place = requestedPlace(question, forms);
  const actor = !fact && actorEvidence(question, forms);
  const condition = conditionalTerms(question, query, forms);
  const recognition = condition.find(word => /^(?:recognise|recognize|identify)$/u.test(word));
  if (recognition) {
    for (const word of ['recognise', 'recognize', 'identify']) forms.set(word, recognition);
  }
  const actionTerms = condition.length ? query.filter(term => !condition.includes(term)) : [];
  const instruction = actionTerms.length && question.toLowerCase().match(/^(?:what|how|where|when) (?:should|can|do|must) (?:i|we|you|they) (\p{L}+)\b/u)?.[1];
  const verb = instruction && actionTerms.includes(instruction) ? instruction : undefined;
  if (verb === 'write' || verb === 'record') {
    for (const word of ['write', 'record', 'mark', 'draw', 'note']) if (!forms.has(word)) forms.set(word, verb);
  }
  const result = finalResult(question, forms);
  const relation = sourceRelation(question, forms);
  const { counts, weights } = termWeights(query, sources, forms);
  const names = new Set((question.match(/\b\p{Lu}[\p{Ll}’-]+/gu) || []).map(name => name.toLowerCase()).filter(name => counts.get(name)));
  const primaryName = [...names].sort((a, b) => counts.get(a)! - counts.get(b)!)[0];
  const uniqueListContext = list?.context.some(term => counts.get(term) === 1);
  const proposal = requestedProposal(question, counts);
  const distinctive = query.filter(word => counts.get(word) && weights.get(word)! >= 9);
  // One shared word cannot establish a two-word topic. Never substitute a
  // different year, page, or date when the learner gave a number.
  const requiredMatches = Math.min(query.length, Math.max(2, Math.ceil(query.length / 2)));
  const operation = question.match(/\b(\w+) (?:times|plus|minus) (\w+)\b/iu);
  const numbers = query.filter(term => (/^\p{N}+$/u.test(term) || (operation && amountWords.has(term)))
    && term !== list?.size.toString());
  // A cue at [0:18] isn't evidence for "18 trays". Ignore cue numbers
  // during ranking and sentence selection unless the reader asks for that time.
  const requestedTimes = new Set(question.match(/\b(?:\d+:)?\d+:[0-5]\d\b/gu));
  const vocabulary = [...forms.keys()].some(word => ignored.has(word))
    ? (text: string) => tokens(text).filter(word => !ignored.has(word) || forms.has(word)) : terms;
  const passageTerms = numbers.length ? (text: string) => vocabulary(
    text.replace(cueMarks, (cue, time: string) => requestedTimes.has(time) ? cue : ''),
  ) : vocabulary;
  // “What does X mean?” is commonly answered with “X means ...”.
  const departure = why && query.includes('leave');
  const matchTerms = (text: string) => {
    if (condition.includes('missing')) text = text.replace(/\b(?:fallen|fell|falls?)\s+off\b/giu, 'missing');
    if (condition.includes('cannot')) text = text.replace(/\b(?:don['’]t|can['’]t|do not|can not)\b/giu, 'cannot');
    if (departure) text = text.replace(/\b(?:depart(?:s|ed)?|retire[ds]?|go\s+now|go\s+away)\b/giu, 'leave');
    const words = passageTerms(normalise(place ? place.normalize(text) : text)).map(word => forms.get(word) ?? word);
    if (object?.description?.test(text)) words.push(object.verb);
    return words;
  };
  const ranked: { score: number; citation: Citation }[] = [];
  let related: Citation | undefined;
  let relatedScore = 0;
  for (const source of sources) {
    const content = source.content || '';
    const context = meaningRequest?.context ?? place?.context;
    if (context?.length) {
      const available = new Set(tokens(source.title + ' ' + content));
      if (!context.every(term => available.has(term) || (source.type === 'youtube' && /^(?:lecture|video|transcript)$/u.test(term)))) continue;
    }
    const speakerPresent = !proposal || proposal.speaker.every(word => new RegExp('\\b' + word + '\\b', 'iu').test(content));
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
    const passages = !byLine && (speech || section) ? speechSpans(spans, content, section?.heading)
      : byLine || (fact && !prompt) ? spans : withDialogue(spans, content, role, prompt);
    for (const span of passages) {
      const index = span.to;
      const line = content.slice(span.start, span.end);
      const current = matchTerms(line);
      const prior = previousSpan;
      const adjacent = prior && prior.to >= span.from - 1;
      const response = !byLine && prior && span.from - prior.to === 2 && !questionEnd.test(line)
        && questionEnd.test(content.slice(Math.max(prior.start, prior.end - 8), prior.end));
      const before = !span.response && (adjacent || response) ? previous : [];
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
        const explicit = why && (causalLink.test(line) || (!byLine && adjacent
          && /\b(?:said|explained|replied)\b[^.!?]{1,60}\.\s*$/iu.test(citation.excerpt || '')
          && /^\s*[“"](?:I|we)\s+(?:can|cannot|don['’]t|didn['’]t|do not|need|must|want|have)\b/iu.test(line)));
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
      const outcome = !byLine && result?.(current, line, content.slice(Math.max(0, span.start - 800), span.start));
      if (outcome && !current.includes(outcome)) current.push(outcome);

      // A definition often opens the next sentence by repeating the term.
      // Keep the explanation together with the speaker's statement.
      const definition = !!focus && !byLine && current[0] === focus && before.includes(focus)
        && query.some(term => term !== focus && before.includes(term));
      // Otherwise only combine adjacent spans if both contribute distinct
      // terms. Require an outcome or wage in the subject's own sentence.
      const joinTerms = counted ? subject : query;
      // A contrasting instruction starts a new example. Joining it to the
      // previous demonstration would also send playback to the wrong cue.
      const contrast = byLine && cueStart.test(line) && /\b(?:instead|by contrast|on the other hand)\b/iu.test(line);
      const complementary = before.length > 0
        && !contrast
        && (byLine || query.filter(term => current.includes(term) && before.includes(term)).length < 2)
        && joinTerms.some(term => before.includes(term) && !current.includes(term))
        && joinTerms.some(term => current.includes(term) && !before.includes(term));
      // A condition can introduce an instruction in the next sentence.
      // Require the requested imperative, without borrowing a different step.
      const nextStep = verb && !byLine && adjacent && current[0] === verb && !before.includes(verb)
        && !/\b(?:if|unless)\b/iu.test(line) && condition.every(term => before.includes(term));
      const joined = !fact && !actor && (!condition.length || nextStep) && before.length > 0 && prior && span.end - prior.start <= 1200
        && (!counted || !/[.!?。！？]["'”’)]*\s*$/u.test(lines[index - 1]))
        && (definition || complementary || nextStep);
      const lineTerms = joined ? [...before, ...current] : current;
      const words = new Set(lineTerms);
      const matched = query.filter(term => words.has(term));
      // Related evidence is a single unmodified span. Never use its
      // score for the answer pool or stitch incidental words across cues.
      if (includeRelated && !ranked.length && line.length <= 1200 && (!primaryName || current.includes(primaryName))) {
        const local = matched.filter(term => current.includes(term) && !weakVerbs.has(term));
        if (place?.object.length ? place.object.every(term => local.includes(term)) : local.length >= requiredMatches) {
          const score = local.reduce((sum, term) => sum + 1 + (weights.get(term) || 0), 0) / Math.log2(2 + matchWidth(current, local));
          if (score > relatedScore) {
            relatedScore = score;
            related = { citation_id: 1, source_id: source.id, source_title: source.title, source_type: source.type,
              excerpt: line.trim(), chunk_lines_from: span.from + 1, chunk_lines_to: span.to + 1 };
          }
        }
      }
      if (condition.length) {
        // A short condition can hinge on a single qualifier. Longer
        // hypotheticals allow paraphrase but must still describe the action.
        const minimum = condition.length <= 3 ? condition.length : Math.ceil(condition.length / 2);
        if (condition.filter(term => words.has(term)).length < minimum) continue;
        if (verb && !words.has(verb)) continue;
        if (actionTerms.length > 1 && !actionTerms.some(term => words.has(term))) continue;
      }
      if (property && (!words.has(property) || (primaryName && !words.has(primaryName)))) continue;
      if (requiredField.some(term => !words.has(term))) continue;
      if (field.length >= 2 && !field.every(term => words.has(term))) continue;
      if (numbers.some(number => !words.has(number))) continue;
      if (need && query.includes(need) && (!current.includes(need)
        || !current.some(word => query.includes(word) && word !== need && word !== 'need' && !weakVerbs.has(word)))) continue;
      if (passive && !passive(line, current)) continue;
      if (proposal && (!speakerPresent || !current.includes(proposal.topic))) continue;
      const permitted = list?.category && current.includes(list.category)
        && permittedItems(line, list.category, list.size, list.context.at(-1)!);
      const labeledList = list && list.label.every(term => current.includes(term)) && hasList(line, list.size, list.label);
      if (list && !permitted && !labeledList && !list.context.every(term => words.has(term))) continue;
      const alternatives = mistaken && current.includes(mistaken) && line.split(/\bor\b/iu).length === 2
        && /\b(?:thought|believed|assumed|seemed)\b[^.!?]*\bor\b[^.!?]*\b(?:but|until|actually|instead)\b/iu.test(line)
        && tokens(line.split(/\b(?:but|until|actually|instead)\b/iu).at(-1) || '').includes(mistaken);
      // A newly introduced role can be identified at the start of the
      // next paragraph without repeating the name of the observer.
      const identified = identity && primaryName && !byLine && matched.length === 1 && identity(line)
        && prior && span.from === prior.to + 2
        && matchTerms(content.slice(Math.max(0, prior.start - 400), prior.end).split(/\n\s*\n/u).at(-1) || '')
          .includes(primaryName) && matchTerms(content.slice(prior.start, prior.end)).includes(matched[0]);
      const explicit = identified || alternatives || permitted || labeledList || uniqueListContext || (proposal && counts.get(proposal.topic) === 1
        && proposal.statement.test(line) && !questionEnd.test(line));
      // A rare subject with a second matching term is often stronger evidence
      // than several generic action words. Keep stricter checks for fact slots.
      const flexible = !fact && !list && !property && !/^how many\b/iu.test(question) && !attribute && matched.length >= 2;
      const repetition = flexible && phrase.length > query.length
        ? repeatedMatch(phrase, tokens(line).map(word => forms.get(word) ?? word), matched) : 0;
      if (nominal && !repetition && matched.length !== query.length) continue;
      const hasDestination = route && destination.test(line);
      const anchored = flexible && (hasDestination || repetition > 0 || (distinctive.length
        ? distinctive.some(term => words.has(term)) : matched.includes(primaryName)));
      if (!explicit && !anchored && matched.length < requiredMatches) continue;
      // A name plus a generic verb isn't evidence for a missing topic.
      if (!explicit && matched.length < query.length && matched.filter(word => !weakVerbs.has(word)).length < 2) continue;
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
      // Equivalent definitions can include extra linking words. Prefer the
      // first complete statement over a compressed restatement later on.
      const width = predicate ? 1 : matchWidth(lineTerms, matched);
      const subjectPair = query.length > 2 && words.has(query[0]) && words.has(query[1]);
      // A weak extra word far from the rest of the phrase shouldn't be
      // enough to move the answer to a different sentence or speaker.
      const spread = Math.max(0, width - Math.max(24, matched.length * 6));
      // A new name in the second sentence can mark a change of subject.
      // Prefer the named subject followed by its own description.
      const leadIn = joined && !byLine && primaryName && !before.includes(primaryName) ? before.length : 0;
      // A speaker's own explanation is more direct evidence of motive
      // than commentary mentioning the same event.
      const personalReason = why && primaryName && current.includes(primaryName)
        && /\b(?:said|replied|answered|explained)\b/iu.test(line)
        && /\b(?:for|because|since)\s+(?:I|we)\b/u.test(line);
      const explainsClaim = claim.length >= 2 && !questionEnd.test(line) && claim.every(term => current.includes(term))
        && /[;:]\s*\p{L}+/u.test(line);
      const score = support + (direction === 1 ? support / matched.length : 0)
        + (explainsClaim ? support : 0)
        + (why && span.response ? support : personalReason ? support / 2 : 0)
        + (hasDestination ? support : 0)
        + Number(subjectPair) + Number(words.has(query[0])) + repetition * 10
        + Number(!predicate && containsPhrase) + Number(definition && joined)
        + (mentionsSpeaker ? 2 : 0) + (explainsTopic ? 1 : 0)
        - (byLine ? 0 : 0.5 * Math.log(width) + Math.min(12, spread * 0.5))
        - Math.min(2, leadIn / 20) - (index < body ? 2 : 0);
      if (ranked.length === capacity && score <= ranked[capacity - 1].score) continue;
      // A PDF can put the quantity on the next line after a count cue.
      // Don't attach arbitrary preceding text, headings or entire paragraphs.
      const wrappedCount = counted && source.type === 'pdf' && /^\s*\p{N}/u.test(line)
        && /\S\s+\b(?:exactly|approximately|nearly|about|around|uses?|contains?|total of)\s*$/u.test(lines[index - 1] || '');
      const quote = byLine && !speech ? quotePassage(lines, joined || wrappedCount ? index - 1 : index, index, matched, matchTerms)
        : { excerpt, chunk_lines_from: first.from + 1, chunk_lines_to: index + 1 };
      // A prompt asking for information is not itself evidence. Preserve
      // a terse, explicitly attributed volunteer response with its prompt
      // when the reply cannot stand alone ("I will!").
      if (!direct && questionEnd.test(quote.excerpt) && ((byLine && /^(?:what|who|where|which|when|how|why)\b/iu.test(question)) || fact)) {
        const next = lines[index + 1] || '';
        const at = cueTime(line);
        const then = cueTime(next);
        if (!byLine || !/^who\b/iu.test(question) || at === undefined || then === undefined || then < at || then - at > 60
          || !/^\s*\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){0,3}:\s*I(?: (?:will|can|am)|['’]ll do (?:it|that))[.!]?\s*$/u.test(next.replace(cueStart, ''))) continue;
        quote.excerpt = content.slice(first.start, span.end + 1 + next.length).trim();
        quote.chunk_lines_to = index + 2;
        if (quote.excerpt.length > 1200) continue;
      }
      if (evidence && !evidence.test(quote.excerpt)) continue;
      if (colourChange) {
        const action = colourChange[1].toLowerCase();
        const target = terms(colourChange[2]);
        if (!target.length || !words.has(action) || !target.every(word => words.has(word))) continue;
        // A suggested colour may contrast with an actual choice, as in
        // "the doors should be red, but we made them blue".
        const changed = quote.excerpt.replace(/[—:]/gu, '; ').split(clauseBreak).some((clause, i, clauses) => {
          const parts = tokens(clause);
          const at = parts.findIndex(word => forms.get(word) === action || word === 'made');
          if (at < 0 || /\b(?:not|never|might|should|would|ought|could)\b/iu.test(clause)) return false;
          const after = parts.slice(at + 1);
          return colourValue.test(after.join(' ')) && (after.includes(target[0])
            || (/^(?:them|it)$/u.test(after[0]) && i > 0 && tokens(clauses[i - 1]).includes(target[0])));
        });
        if (!changed) continue;
      }
      if (place && !place.supports(quote.excerpt, content.slice(Math.max(0, first.start - 1000), first.start))) continue;
      if (item.length && !hasCount(quote.excerpt, item, forms)) continue;
      if (fact && !fact.accepts(quote.excerpt, content.slice(Math.max(0, first.start - 1000), first.start))) continue;
      if (actor && !actor(quote.excerpt)) continue;
      if (object && !object.accepts(quote.excerpt)) continue;
      if (list && !permitted && !alternatives && !hasList(quote.excerpt, list.size, labeledList ? list.label : list.context)) continue;
      const citation = { citation_id: 1, source_id: source.id, source_title: source.title,
        source_type: source.type, ...quote };
      if (!direct && !span.response && (!byLine || (why && quote.chunk_lines_to === index + 1))) {
        pending = { citation, start: byLine ? content.indexOf(quote.excerpt, first.start) : first.start };
      }
      ranked.push({ score, citation });
      ranked.sort((a, b) => b.score - a.score);
      if (ranked.length > capacity) ranked.pop();
    }
  }
  // Do not take a description of an ongoing action as an explanation.
  // Check only after a following sentence has had a chance to supply it.
  const ongoing = why && /\b(?:is|are|was|were)\b.*\b\p{L}+ing\b/iu.test(question);
  const candidates = ongoing ? ranked.filter(({ citation }) => matchTerms(citation.excerpt ?? '')
    .some(term => !modifiers.has(term) && !query.includes(term))) : ranked;
  if (acrossSources) return { supported: [], related: candidates[0]?.citation ?? related };
  return {
    supported: candidates.map(({ citation }, index) => ({ ...citation, citation_id: index + 1 })),
    related: candidates.length ? related : ranked[0]?.citation ?? related,
  };
}
