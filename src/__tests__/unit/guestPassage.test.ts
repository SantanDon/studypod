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

it('keeps the beginning of a long wrapped sentence when the match is near its end', () => {
  const answer = 'Alder bark\r\nwas, despite the trouble\r\nof collecting it in winter,\r\nthe traditional source\r\nof the reddish dye\r\nin the valley.';
  const text = 'Field notes\r\n\r\nAn earlier observation. ' + answer + ' Later observations follow.';
  expect(search('What was the source of reddish dye in the valley?', text)).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 8, excerpt: answer,
  });
});

it('prefers a distinctive name over common terms repeated throughout the source', () => {
  const noise = 'The route the crew choose is quite short.\n\n'.repeat(25);
  const answer = 'Ingrid advised the crew. She recommended the northern route.';
  expect(search('Which route did Ingrid and the crew choose?', noise + answer)).toMatchObject({
    chunk_lines_from: 51, chunk_lines_to: 51, excerpt: answer,
  });
});

it('uses the main text to break a tie with an introduction while retaining unique front matter', () => {
  const text = 'Chapter 1\nChapter 2\n\nThe small basin was filled.\n\nDedication.\n\nChapter 1\n\nThe small basin was filled with gravel.';
  expect(search('small basin', text)).toMatchObject({ chunk_lines_from: 10, excerpt: 'The small basin was filled with gravel.' });
  expect(search('Dedication', text)).toMatchObject({ chunk_lines_from: 6, excerpt: 'Dedication.' });
});

it('keeps the immediate answer to a quoted question within its paragraph', () => {
  const answer = 'Which island did they reach?\nIt was Crete.';
  expect(search('Which island did they reach?', answer + ' That was in June.')).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 2, excerpt: answer,
  });
  expect(search('Which island did they reach?', 'Which island did they reach?\n\nAnother idea.')).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 1,
  });
});

it('declines a question when only a name and a generic verb match', () => {
  const text = 'The field team saw Nadia use a magnifying glass.';
  expect(search('Which telescope did Nadia use?', text)).toBeUndefined();
  expect(search('Which glass did Nadia use?', text)).toMatchObject({ excerpt: text });
});

it('finds a short enumeration after a distinctive context without inventing the requested number', () => {
  const answer = 'For navigation the crew carried a compass,\r\na chart and a sextant.';
  const text = 'The crew left at dawn.\r\n\r\n' + answer + ' Their return was delayed.';
  for (const count of ['three', '3']) {
    expect(search('Which ' + count + ' tools did the crew use for navigation?', text)).toMatchObject({
      chunk_lines_from: 3, chunk_lines_to: 4, excerpt: answer,
    });
  }
  expect(search('Name four tools for navigation.', text)).toBeUndefined();
  expect(search('List three tools for navigation.', 'For navigation they carried a compass and a chart.')).toBeUndefined();
  expect(search('List three tools for navigation.', 'For navigation they used maps. Rain, hail and snow followed.')).toBeUndefined();
  expect(search('List three tools for winter navigation.', text)).toBeUndefined();
});

it('does not fall back to a single repeated topic for an otherwise unsupported list', () => {
  const text = 'For breakfast we ordered toast, tea and juice.\n\nFor breakfast we also had eggs, fruit and bread.';
  expect(search('What three tools did Sam collect for breakfast?', text)).toBeUndefined();
});

it('requires a colour value in the actual quote and can rank a less literal answer above a near miss', () => {
  const mention = 'The colour of the pilot’s uniform was never recorded.';
  const answer = 'The pilot wore a blue uniform.';
  const question = 'What colour was the pilot’s uniform?';
  expect(search(question, mention)).toBeUndefined();
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({ chunk_lines_from: 3, excerpt: answer });
  expect(search('What color was the uniform?', answer)).toMatchObject({ excerpt: answer });
  expect(searchTranscript(question, '[0:34] ' + mention + '\n[0:41] The blue room was empty.')).toBeUndefined();
});

it('distinguishes a named place of origin from a description of the same item', () => {
  const question = 'Which city produced the brass observatory clock?';
  const detail = 'The observatory clock was produced using polished brass.';
  expect(search(question, detail)).toBeUndefined();
  for (const answer of ['Vienna produced the brass observatory clock.', 'The brass observatory clock was produced in Vienna.']) {
    expect(search(question, detail + '\n\n' + answer)).toMatchObject({ chunk_lines_from: 3, excerpt: answer });
  }
});

it('requires a reported result for an event and keeps the winning sentence', () => {
  const question = 'Who won the district relay?';
  const announcement = 'The district relay begins on Friday.';
  for (const line of [announcement, question, 'The district relay winner is unknown.', 'No one won the district relay.']) {
    expect(search(question, line)).toBeUndefined();
  }
  for (const answer of ['Rosa won the district relay.', 'The winner of the district relay was Rosa.']) {
    expect(search(question, announcement + '\r\n' + answer)).toMatchObject({
      chunk_lines_from: 2, chunk_lines_to: 2, excerpt: answer,
    });
  }
  expect(searchTranscript(question, '[0:01] ' + announcement + '\n[0:15] Hana won the hurdles.')).toBeUndefined();
});

it('requires an amount and the requested pay period, without borrowing from a different job or timestamp', () => {
  const question = 'How much money do apprentices earn per day?';
  const detail = 'Apprentices handle money every day.';
  for (const line of [
    detail, 'Apprentices are paid in dollars daily.', 'Apprentices earn $400 a week.',
    'Apprentices work each day. Supervisors earn $190 a day.',
  ]) {
    expect(search(question, line)).toBeUndefined();
  }
  expect(searchTranscript(question, '[0:20] Apprentices are paid daily.')).toBeUndefined();
  for (const answer of ['Apprentices are paid twenty dollars daily.', 'Apprentices earn $55 a day.', 'Apprentices earn 25 per day.']) {
    expect(search(question, detail + '\n\n' + answer)).toMatchObject({ chunk_lines_from: 3, excerpt: answer });
  }
});

it('includes a repeated term’s definition without crossing paragraphs or appending an unrelated sentence', () => {
  const question = 'What does the inspector call acceptable?';
  const opening = 'The inspector calls a finished sample acceptable or defective.';
  const answer = opening + ' Acceptable means that the product\r\npasses all four tests.';
  expect(search(question, 'Preamble.\r\n\r\n' + answer + ' Other notes follow.')).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 4, excerpt: answer,
  });
  expect(search(question, opening + '\n\nAcceptable means something else.')).toMatchObject({ excerpt: opening });
  const term = 'Throughput means work completed per hour.';
  expect(search('What does throughput mean?', term)).toMatchObject({ excerpt: term });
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
