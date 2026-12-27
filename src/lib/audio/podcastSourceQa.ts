import type { EvidencePassage } from './podcastEvidencePlan';
import { isLikelyNonSubstantiveFrontMatter } from './podcastEvidencePlan';

// A saved recording can outlive its source text. Only highlight a verified
// literal match, allowing for line wraps removed during paragraph extraction.
export function locateSourceQuote(content: string, quote: string) {
  const needle = quote.trim().replace(/\s+/g, ' ');
  if (!needle || !content) return;
  const lines = content.split('\n').map(line => line.trim().replace(/\s+/g, ' '));
  const text = lines.filter(Boolean).join(' ');
  const start = text.indexOf(needle);
  if (start === -1) return;
  const end = start + needle.length;
  let offset = 0;
  let from = 0;
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    offset += line.length;
    if (!from && offset > start) from = index + 1;
    if (offset >= end) return { chunk_lines_from: from, chunk_lines_to: index + 1 };
    offset++;
  }
}

// Questions quote a cue, never a reconstructed claim. Keep whole paragraphs in
// the answers so qualifications and the difference between plans and results survive.
const stop = new Set('the that this these those what when where how why who which whose there they their them she her him his our your you its and but with for from then than into about can could may would should will must are was were has have had does because only after before while however although not yet also under over during some other'.split(' '));
function cues(text: string) {
  const words = Array.from(text.matchAll(/[\p{L}][\p{L}\p{M}'’-]*/gu));
  const useful = (word: string) => word.length >= 3 && word.length <= 30 && !stop.has(word.toLowerCase());
  const terms: string[] = [];
  for (const [index, match] of words.entries()) {
    const word = match[0];
    if (!useful(word)) continue;
    const next = words[index + 1];
    if (next && useful(next[0]) && next.index === match.index! + word.length + 1 &&
        text[next.index! - 1] === ' ') terms.push(word + ' ' + next[0]);
    terms.push(word);
  }
  return terms;
}

function ask(text: string, previous: string | undefined, index: number) {
  const terms = cues(text);
  const prior = new Set(previous ? cues(previous).map(term => term.toLowerCase()) : []);
  const shared = terms.find(term => prior.has(term.toLowerCase()));
  const topic = shared || terms.find(term => !term.includes(' '));
  const cue = topic ? ' “' + topic + '”' : '';
  const lead = shared ? (index % 2 ? 'Both passages mention' : 'We hear the same wording again,') + cue + '. ' : '';
  const context = !shared && cue ? 'The passage mentions' + cue + '. ' : '';
  const prompt = (question: string) => ({text: lead + context + question, linksPrevious: Boolean(shared)});
  if (/\b(?:unless|only if|only when|provided that|as long as|except when)\b/i.test(text)) {
    return prompt('What condition should we keep in mind?');
  }
  if (/\b(?:because|due to|as a result of)\b/i.test(text)) {
    return prompt('What reason does the source give?');
  }
  if (/\b(?:however|although|but|whereas|in contrast)\b/i.test(text)) {
    return prompt('What contrast should we listen for?');
  }
  if (/\b(?:planned|proposed|not yet|might|could|uncertain)\b/i.test(text)) {
    return prompt('What does the wording leave open?');
  }
  if (shared) return prompt('What does the next passage say?');
  if (!cue) return prompt('What are the exact words in this passage?');
  const textPrompt = [
    'What does the source tell us about' + cue + '?',
    'And how does the text use the word' + cue + '?',
    'Can you find the passage about' + cue + '?',
    'What do we learn from the reference to' + cue + '?',
  ][index % 4];
  return {text: textPrompt, linksPrevious: false};
}

export function compileSourceQa(passages: EvidencePassage[], host: string, respondent: string, ceiling: number, signal?: AbortSignal) {
  const groups = new Map<string | undefined, EvidencePassage[]>();
  for (const passage of passages) {
    if (isLikelyNonSubstantiveFrontMatter(passage.text)) continue;
    if (!groups.has(passage.sourceId)) groups.set(passage.sourceId, []);
    groups.get(passage.sourceId)!.push(passage);
  }
  const segments: {speaker: string; text: string}[] = [];
  const segmentEvidence: {segmentIndex: number; kind: 'question' | 'quotation'; evidence: {passageId: string; quote: string; sourceId?: string}[]}[] = [];
  const selected: EvidencePassage[] = [];
  const seen = new Set<string>();
  let words = 0;
  // Give each source a turn before returning to the first. Skip any passage
  // that would require truncation, and never fill the episode with duplicates.
  for (let row = 0; row < passages.length && selected.length < 6; row++) {
    for (const group of groups.values()) {
      signal?.throwIfAborted();
      const passage = group[row];
      if (!passage || seen.has(passage.text)) continue;
      const previous = selected[selected.length - 1];
      const {text: question, linksPrevious} = ask(passage.text, previous?.text, selected.length);
      const size = (question + ' ' + passage.text).split(/\s+/u).length;
      if (words + size > ceiling) continue;
      const reference = (p: EvidencePassage) => ({passageId: p.id, quote: p.text, sourceId: p.sourceId});
      const evidence = [reference(passage)];
      const questionEvidence = previous && linksPrevious ? [reference(previous), ...evidence] : evidence;
      segmentEvidence.push({segmentIndex: segments.length, kind: 'question', evidence: questionEvidence});
      segments.push({speaker: host, text: question});
      segmentEvidence.push({segmentIndex: segments.length, kind: 'quotation', evidence});
      segments.push({speaker: respondent, text: passage.text});
      selected.push(passage);
      seen.add(passage.text);
      words += size;
      if (selected.length === 6) break;
    }
  }
  if (!selected.length) throw new Error('No complete passage fits the Q&A. Choose a shorter section with source text.');
  return {
    title: 'Source Q&A', segments, words, segmentEvidence,
    evidencePassageIds: selected.map(p => p.id),
    evidenceSourceIds: [...new Set(selected.flatMap(p => p.sourceId ? [p.sourceId] : []))],
  };
}
