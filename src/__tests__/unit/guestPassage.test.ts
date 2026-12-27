import { expect, it } from 'vitest';
import { findGuestPassage, revisionGuide } from '@/lib/chat/guestPassage';
import type { LocalSource } from '@/services/localStorageService';

function search(question: string, content: string) {
  return findGuestPassage(question, [{ id: 'book', title: 'Book', type: 'pdf', content } as LocalSource]);
}

function searchTranscript(question: string, content: string) {
  return findGuestPassage(question, [{ id: 'video', title: 'Transcript', type: 'youtube', content }]);
}

it.each([
  ['What type of cash flow analysis is mentioned?', "[7:34] There's this idea", '[7:58] like use a discounted cash flow analysis', '[8:22] ambition.'],
  ['What kind of prose is a huge red flag?', "[0:00] clout chaser, someone that's lying", '[0:10] sending out obviously AI generated prose, huge red flag.', '[0:16] cloud slop in an email to us'],
  ['What do they do live on air?', '[0:15] This show puts the fun back', '[0:22] strategies, review effective sales tactics, and even cold call live on air.', '[0:27] Learn from us'],
])('limits the cited transcript to the matching cue for %s', (question, before, answer, after) => {
  expect(searchTranscript(question, [before, answer, after].join('\n'))).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 2, excerpt: answer,
  });
});

it('keeps both cues when the match spans them and stops before a third cue', () => {
  const answer = '[1:02:03] The Cedar experiment used\r\n[1:02:05] seventeen blue trays';
  const text = 'Introduction\r\n' + answer + '\r\n[1:02:08] Later that week.';
  expect(searchTranscript('How many blue trays did the Cedar experiment use?', text)).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 3, excerpt: answer,
  });
});

it('never substitutes a cue timestamp for a quantity in the question', () => {
  const cue = '[0:18] The class used 17 blue trays.';
  const question = 'Did the class use 18 blue trays?';
  expect(searchTranscript(question, cue)).toBeUndefined();
  expect(searchTranscript(question, cue + ' Later the class used 18 blue trays.')).toMatchObject({
    chunk_lines_from: 1, excerpt: 'Later the class used 18 blue trays.',
  });
  expect(searchTranscript('What happened at 0:18?', cue)).toMatchObject({ excerpt: cue });
});

it('stops before a separate timestamp heading', () => {
  const answer = 'A discounted cash flow analysis';
  const text = '## [7:58]\n' + answer + '\n## [8:22]\nAmbition.';
  expect(searchTranscript('cash flow', text)).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 2, excerpt: answer,
  });
});

it('keeps an untimed line wrapping within a cue', () => {
  const answer = '[0:18] Three seedlings grow\nin each tray.';
  expect(searchTranscript('seedlings', answer + ' Next part.\n[0:22] Other notes.')).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 2, excerpt: answer,
  });
});

it('cites both lines of a wrapped passage when each supplies search terms', () => {
  expect(search('What did Dr. Smith see on the landing on April 16?', 'Intro\nApril 16, Dr. Smith saw\na bird on the landing.\nAfterwards')).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 3, excerpt: 'April 16, Dr. Smith saw\na bird on the landing.',
  });
});

it('does not bridge blank paragraphs or invent absent evidence', () => {
  expect(search('blue train station', 'blue\n\ntrain')).toBeUndefined();
  expect(search('orbital period of Saturn', revisionGuide.content)).toBeUndefined();
  expect(search('What should I do on Friday?', revisionGuide.content)).toMatchObject({ chunk_lines_from: 9, chunk_lines_to: 9 });
});

it('prefers an explicit identification to a mention', () => {
  expect(search('Who is the author of the report?', 'The author wrote the report.\n\nThe report concludes that\nSam is the author.')).toMatchObject({ chunk_lines_from: 3, chunk_lines_to: 4 });
});

it('distinguishes a possessive mention from an identity', () => {
  expect(search('Who is the editor?', "It is the editor's choice.\n\nLee is the editor.")).toMatchObject({ chunk_lines_from: 3 });
});

it('prefers statements about a topic and keeps a wrapped ending', () => {
  expect(search('What does the author say about winter storms?', 'We noticed winter storms.\n\nWinter storms often bring rain or\nsnow.')).toMatchObject({ chunk_lines_from: 3, chunk_lines_to: 4 });
});


it('rejects partial two-term matches and conflicting dates', () => {
  expect(search('plague bacillus', 'A plague broke out.')).toBeUndefined();
  expect(search('What happened on April 16?', 'It happened on April 17.')).toBeUndefined();
  expect(search('April 16', 'April\n16 was a Friday.')).toMatchObject({ chunk_lines_from: 1, chunk_lines_to: 2 });
  for (const question of revisionGuide.questions) expect(search(question, revisionGuide.content)).toBeDefined();
});

it.each(['How many blue trays does the Cedar experiment use?', 'How many blue trays are in the Cedar experiment?'])('trims preambles for %s', question => {
  const answer = 'The Cedar experiment uses exactly 17 blue trays.';
  expect(search(question, 'Intro. ' + answer + ' The seedlings')).toMatchObject({ excerpt: answer });
});

it('keeps the quantity and subject of a passive count question together across a PDF wrap', () => {
  const answer = 'The Cedar experiment uses exactly\n17 blue trays.';
  const text = 'Synthetic StudyPod acceptance material. ' + answer + ' Each tray contains three bean seedlings.';
  expect(search('How many blue trays were used?', text)).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 2, excerpt: answer,
  });
  expect(search('How many red trays were used?', text)).toBeUndefined();
  expect(search('How many blue trays were used?', 'We used 17 blue lids and 3 green trays.')).toBeUndefined();
  expect(search('How many blue trays were used in 2024?', 'In 2023 we used 17 blue trays.')).toBeUndefined();
});

it.each(['Materials counted', 'The other samples were counted.', 'The group uses exactly\n'])(
  'does not prepend a heading, completed sentence or separate paragraph (%#)', prefix => {
    expect(search('How many blue trays were counted?', prefix + '\n17 blue trays.')).toMatchObject({
      chunk_lines_from: prefix.split('\n').length + 1, excerpt: '17 blue trays.',
    });
  },
);

it('keeps a name with its title when shortening a quote', () => {
  expect(search('Who is the editor?', 'Preface. Dr. Finch is the editor.')).toMatchObject({ excerpt: 'Dr. Finch is the editor.' });
});

it('keeps complete PDF sentences with exact original line breaks', () => {
  const text = "Test notes. The Cedar experiment uses\r\nexactly 17 blue trays. Each tray\r\ncontains three seedlings. More text.";
  const match = search('How many blue trays does the Cedar experiment use?', text);
  expect(match).toMatchObject({ chunk_lines_from: 1, chunk_lines_to: 2, excerpt: "The Cedar experiment uses\r\nexactly 17 blue trays." });
  expect(text).toContain(match!.excerpt);
  expect(search('seedlings', 'Three seedlings grow\nin each tray. Next part')).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 2, excerpt: 'Three seedlings grow\nin each tray.',
  });
  expect(search('seedlings', 'Three seedlings grow\n\nNew paragraph.')).toMatchObject({ chunk_lines_to: 1 });
});
