import { expect, it } from 'vitest';
import { findSourceComparison } from '@/lib/chat/sourceComparison';

const first = { id: 'a', type: 'pdf', title: 'Mira’s Journey.pdf', content: 'Mira wakes up on a hillside.' };
const second = { id: 'b', type: 'text', title: 'The Crossing', content: 'Jo wakes up beside a lake.' };
const request = "At the ends of Mira's Journey and the Crossing, where do Mira and Jo each wake up?";

it('resolves two standalone questions independently in request order', () => {
  const question = "Where does Jo wake up, and where does Mira wake up in Mira’s Journey?";
  expect(findSourceComparison(question, [first, second])?.map(c => [c.citation_id, c.source_id, c.excerpt]))
    .toEqual([[1, 'b', second.content], [2, 'a', first.content]]);
});

it.each([
  'Where does Jo wake up, and where does Mira wake up in The Crossing?',
  'Where does Jo wake up, and why did Mira leave?',
  'Where does Jo wake up, and where does Mira wake up, and who is lost?',
  'Where does Jo wake up, and where does Jo wake up?',
])('never returns a partial or misattributed pair (%s)', question => {
  expect(findSourceComparison(question, [first, second])).toEqual([]);
});

it('binds each named subject to the corresponding title and numbers original evidence in request order', () => {
  const results = findSourceComparison(request, [second, { ...first, id: 'extra', title: 'Another' }, first]);
  expect(results).toEqual([
    expect.objectContaining({ citation_id: 1, source_id: first.id, source_title: first.title,
      excerpt: first.content, chunk_lines_from: 1, chunk_lines_to: 1 }),
    expect.objectContaining({ citation_id: 2, source_id: second.id, source_title: second.title,
      excerpt: second.content, chunk_lines_from: 1, chunk_lines_to: 1 }),
  ]);
});

it('keeps conjunctions within titles and a single shared subject intact', () => {
  const a = { ...first, title: 'Sand and Sea', content: 'Mira bought the lantern in York.' };
  const b = { ...second, content: 'Mira bought the lantern in Leeds.' };
  for (const question of [
    'Where did Mira buy the lantern in both books?',
    'In “Sand and Sea” and The Crossing, where did Mira buy the lantern?',
    'Where did Mira buy the lantern in Sand and Sea and The Crossing?',
  ]) {
    expect(findSourceComparison(question, [a, b])?.map(c => c.excerpt)).toEqual([a.content, b.content]);
  }
});

it.each([
  'Mira wakes up beside a lake.',
  'Jo wakes up. Mira camped beside a lake.',
  'Jo wakes up at dawn.',
  'Where does Jo wake up?',
  'Jo never wakes up beside a lake.',
  'Jo wakes up beside a lake. ' + 'Many years passed. '.repeat(50),
  '',
  null,
])('withholds both citations if the second source cannot support the requested fact (%#)', content => {
  expect(findSourceComparison(request, [first, { ...second, content }])).toEqual([]);
});

it('refuses missing, duplicate and ambiguous sources', () => {
  expect(findSourceComparison(request, [first])).toEqual([]);
  expect(findSourceComparison(request, [first, { ...second, id: first.id }])).toEqual([]);
  expect(findSourceComparison(request, [first, second, { ...second, id: 'c', title: 'Crossing.txt' }])).toEqual([]);
  expect(findSourceComparison('Where does Jo wake up in both books?', [first, second, { ...second, id: 'c' }])).toEqual([]);
});

it.each([
  'where do Mira and Jo wake up?',
  'where do Jo and Mira each wake up?',
  'who wakes up earlier?',
  'how are Mira and Jo different?',
  'where do Mira and Jo each wake up and eat breakfast?',
])('does not infer a comparison or drop requirements for "%s"', question => {
  expect(findSourceComparison("In Mira's Journey and The Crossing, " + question, [first, second])).toEqual([]);
});

it.each([
  'Where does Jo wake up?',
  'In The Crossing, where does Jo wake up?',
  'Where does Jo wake up in The Crossing?',
  'Where do Mira and Jo wake up?',
  'In Sand and Sea, what are the names of both islands?',
  'Where did Jo buy the map in York and resell it in Leeds?',
  'What was Jo holding in both hands?',
  'In both cases, where was the key?',
])('delegates single-source questions unchanged (%s)', question => {
  expect(findSourceComparison(question, [first, second, { ...second, id: 'c', title: 'Sand and Sea' }])).toBeUndefined();
});

it('resolves a preposition inside a title and preserves the order of reversed names', () => {
  const a = { ...first, title: 'A Walk in Winter', content: first.content + '\n' };
  const results = findSourceComparison('Where do Jo and Mira each wake up in The Crossing and A Walk in Winter?', [a, second]);
  expect(results?.map(c => c.source_id)).toEqual([second.id, a.id]);
});

it.each([
  "Compare Mira's Journey and the Crossing.",
  "In both books, where do Mira and Jo each wake up?",
  "In Mira's Journey and the Crossing, where do Mira and Jo each wake up after the festival?",
  "In Mira's Journey and the Crossing, where do Mira and Jo each wake up? Where does Jo live?",
])('abstains on ungrounded joint claims and ambiguous scope (%s)', question => {
  expect(findSourceComparison(question, [first, second])).toEqual([]);
});
