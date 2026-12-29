import { expect, it } from 'vitest';
import { findGuestMatch, findGuestPassage, findGuestPassages, revisionGuide } from '@/lib/chat/guestPassage';
import type { LocalSource } from '@/services/localStorageService';

function search(question: string, content: string) {
  return findGuestPassage(question, [{ id: 'book', title: 'Book', type: 'pdf', content } as LocalSource]);
}

function searchTranscript(question: string, content: string) {
  return findGuestPassage(question, [{ id: 'video', title: 'Transcript', type: 'youtube', content }]);
}

it('requires the same actor, action, object and location for a purchase', () => {
  const question = 'Where did Mira buy the lantern?';
  const other = 'Mira took the lantern from a crate. Mira said Tomas bought the lantern in York.';
  expect(search(question, other)).toBeUndefined();
  expect(search(question.toLowerCase(), other)).toBeUndefined();
  expect(search('Where did the diver buy the lantern?', 'The diver took the lantern from a crate.')).toBeUndefined();
  const answer = 'Mira purchased the lantern at the trading post.';
  expect(search(question, other + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('distinguishes a definition from discussions and reversed claims', () => {
  const question = 'Find the quote defining momentum as mass times velocity.';
  const other = 'Momentum was discussed alongside mass times velocity. Mass times velocity is momentum.';
  expect(search(question, other)).toBeUndefined();
  expect(search(question, 'Momentum is not mass times velocity.')).toBeUndefined();
  const answer = 'Momentum is defined as mass times velocity.';
  expect(search(question, other + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('ties a category value to the requested group', () => {
  const question = 'Which metal is associated with the divers?';
  expect(search(question, 'The divers traded with sailors. Copper is associated with the sailors.')).toBeUndefined();
  expect(search(question, 'Wood is associated with the divers.')).toBeUndefined();
  expect(search(question, 'Copper is associated with the divers.')).toBeDefined();
});

it('distinguishes reaching an age from an interval', () => {
  const question = 'At what age do apprentices graduate?';
  expect(search(question, 'Apprentices graduate after four years.')).toBeUndefined();
  expect(search(question, 'Apprentices graduate at twenty years of age.')).toBeDefined();
});

it('keeps a why question with the immediate explanation across a short attribution', () => {
  const scene = 'The sailors were lowering the sails.';
  const answer = '“Why are you lowering the sails?”\n\nRae said nothing. “Because a storm is coming,” said Kit.';
  expect(search('Why were the sailors lowering the sails?', scene)).toBeUndefined();
  expect(search('Why were the sailors lowering the sails?', scene + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('borrows the activity only from a matching duration prompt with an immediate answer', () => {
  const question = 'How many hours of practice did Rosa have on Monday?';
  const prompt = '“How many hours of practice?” asked Ben.\n\n';
  const answer = '“Three hours on Monday,” said Rosa.';
  expect(search(question, prompt + answer)).toMatchObject({ excerpt: prompt + answer });
  expect(search(question, prompt.replace('practice', 'travel') + answer)).toBeUndefined();
  expect(search(question, prompt + answer.replace('hours', 'minutes'))).toBeUndefined();
  expect(search(question, prompt + '“One hour on Monday,” said Rosa.')).toBeDefined();
});

it('requires the requested subject to arise from the stated source', () => {
  const question = 'What type of damage can corrosion arise from?';
  const mention = 'The type of damage includes corrosion. Cracks can arise from fatigue.';
  expect(search(question, mention)).toBeUndefined();
  expect(search(question, 'Fatigue can arise from corrosion.')).toBeUndefined();
  expect(search(question, 'Corrosion does not arise from wear.')).toBeUndefined();
  expect(search(question, 'Does corrosion arise from wear?')).toBeUndefined();
  const answer = 'Corrosion can arise out of surface damage.';
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('keeps a speaker attached to a multi-sentence quotation', () => {
  const question = 'Quote the captain’s words about being lost.';
  const mention = 'The captain listened while Mia said, “We are lost!”';
  const answer = 'The captain cried, “Wait!\nStop! We are lost!”';
  expect(search(question, mention)).toBeUndefined();
  expect(search(question, 'The lost captain said, “We are ready!”')).toBeUndefined();
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({
    excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 4,
  });
});

it('requires the requested speaker’s own cue when another speaker mentions them', () => {
  const question = 'Can you quote what Jonah said about safe travel?';
  const mention = '[00:02] Mia: Jonah knows all about safe travel.';
  const answer = '[00:09] Jonah: Hello. Safe travel requires planning.';
  expect(searchTranscript(question, mention)).toBeUndefined();
  expect(searchTranscript(question, mention + '\n' + answer)).toMatchObject({
    excerpt: answer, chunk_lines_from: 2, chunk_lines_to: 2,
  });
});

it.each([
  [
    'Which app will the team use to map the trail?',
    'The team will map the trail using its notes.',
    'The team will use MapKit to map the trail.',
  ],
  [
    'Which charity will sponsor the summer games?',
    'The charity will sponsor the summer games.',
    'Red Fox will sponsor the summer games.',
  ],
])('requires evidence identifying the requested entity for %s', (question, mention, answer) => {
  expect(searchTranscript(question, '[0:13] Dan: ' + mention)).toBeUndefined();
  expect(searchTranscript(question, '[0:13] Dan: ' + answer)?.excerpt).toContain(answer);
});

it('requires a specific category and matches a passive action to its noun form', () => {
  const question = 'In which type of contest does everyone have a chance of being promoted?';
  const answer = 'In an open contest each entrant has a chance of promotion.';
  expect(search(question, 'A contest gives everyone a chance of promotion.')).toBeUndefined();
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it('allows a placement instruction to identify where to leave an item', () => {
  const question = 'Where should I leave the spare keys?';
  const answer = 'Put the spare keys inside the safe.';
  expect(search(question, 'Check the spare keys inside the safe.')).toBeUndefined();
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it.each([
  ['How wide is the walkway?', 'The walkway is five metres tall.', 'The walkway is 3 metres wide.'],
  ['What temperature does the oven reach?', 'The oven runs for twelve minutes.', 'The oven reaches 240°C.'],
  ['How much flour do the bakers need?', 'The bakers need flour for 30 rolls.', 'The bakers need 500 g of flour.'],
])('requires a measurement of the requested attribute for %s', (question, wrong, answer) => {
  expect(searchTranscript(question, '[0:52] ' + wrong)).toBeUndefined();
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it('requires a reply to identify a volunteer and keeps the prompt only for a brief reply', () => {
  const question = 'Who is checking the inventory?';
  const prompt = '[0:05] Kai: Can someone check the inventory?';
  const answer = "[0:12] Mira: I'll check the inventory.";
  const brief = '[0:12] Mira: I will!';
  expect(searchTranscript(question, prompt)).toBeUndefined();
  expect(searchTranscript(question, prompt + '\n' + answer)).toMatchObject({
    excerpt: answer, chunk_lines_from: 2,
  });
  expect(searchTranscript(question, prompt + '\n' + brief)).toMatchObject({
    excerpt: prompt + '\n' + brief, chunk_lines_from: 1, chunk_lines_to: 2,
  });
  expect(searchTranscript(question, prompt + '\n[2:00] Mira: I will!')).toBeUndefined();
});

it('prefers the reason given in dialogue to a summary in the introduction', () => {
  const summary = 'Mira left the meeting to escape a long debate.';
  const dialogue = 'I must depart, said Mira, because I promised to help my mother.';
  expect(search('Why did Mira leave the meeting?', summary + '\n\nCHAPTER 1\n\n' + dialogue))
    .toMatchObject({ excerpt: dialogue });
});

it('requires the full list when the question specifies the number of names', () => {
  const question = 'What are the names of the three peaks?';
  const complete = 'The three peaks—Elm, Oak, and Pine—stand above the valley.';
  expect(search(question, complete)).toMatchObject({ excerpt: complete });
  expect(search(question, 'The three peaks—Elm, Oak—stand above the valley.')).toBeUndefined();
});

it('preserves the polarity of a condition when looking up recording instructions', () => {
  const question = 'What should I write down if I cannot recognise a specimen?';
  const answer = 'If you cannot identify a specimen, mark the card with a cross.';
  expect(search(question, 'If you can identify a specimen, write its name.')).toBeUndefined();
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it('recognises a duration proposed by a named speaker', () => {
  const answer = '[0:20] Mira: Let’s keep the rehearsal to fifteen minutes.';
  expect(searchTranscript('How long did Mira want the rehearsal to last?', answer))
    .toMatchObject({ excerpt: answer });
});

it('distinguishes exact related evidence from an answer and an unrelated notebook', () => {
  const question = 'How long is the coastal walk?';
  const intro = '[0:13] Bring a water bottle.';
  const mention = '[0:45] The coastal walk starts at 9:30.';
  const source = { id: 'trip', title: 'Itinerary', type: 'youtube', content: intro + '\n' + mention };
  expect(findGuestMatch(question, [])).toEqual({ kind: 'absent' });
  expect(findGuestMatch(question, [{ ...source, content: intro }])).toEqual({ kind: 'absent' });
  expect(findGuestMatch(question, [source])).toEqual({ kind: 'related', citation: {
    source_id: 'trip', source_title: 'Itinerary', source_type: 'youtube', citation_id: 1,
    excerpt: mention, chunk_lines_from: 2, chunk_lines_to: 2,
  } });
  expect(findGuestPassage(question, [source])).toBeUndefined();
  expect(findGuestPassages(question, [source])).toEqual([]);
  const answer = '[2:45] The coastal walk runs from 9:30 to 11:30.';
  const full = [{ ...source, content: source.content + '\n' + answer }];
  expect(findGuestMatch(question, full)).toEqual({ kind: 'match', citation: findGuestPassage(question, full) });
  expect(findGuestPassage(question, full)).toMatchObject({ excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 3 });
});

it('binds a duration to the requested event rather than an adjacent activity or a start delay', () => {
  const question = 'How many minutes does the safety briefing last?';
  for (const mention of [
    'The safety briefing starts in twenty five minutes.',
    'The safety briefing starts at noon and the tour lasts 30 minutes.',
    'The safety briefing starts at noon. The tour lasts 30 minutes.',
    'The safety briefing is on Wednesday. Arrive 10 minutes early.',
  ]) expect(search(question, mention)).toBeUndefined();
  for (const answer of ['The safety briefing takes half an hour.', 'The safety briefing is 25 minutes long.']) {
    expect(search(question, answer)?.excerpt).toBe(answer);
  }
});

it('distinguishes a fee from a duration, booking code or neighbouring price', () => {
  const question = 'How much does the club charge for a two-hour tennis lesson?';
  const mention = 'A tennis lesson lasts two hours.';
  const source = { id: 'club', title: 'Club', type: 'text', content: mention };
  expect(findGuestMatch(question, [source])).toMatchObject({ kind: 'related', citation: { excerpt: mention } });
  expect(search(question, mention + ' Book a court for $20.')).toBeUndefined();
  expect(search(question, 'The two-hour tennis lesson has code 312 and equipment costs $8.')).toBeUndefined();
  expect(search(question, 'The two-hour tennis lesson includes a $10 voucher.')).toBeUndefined();
  for (const answer of ['The two-hour tennis lesson costs $30.', 'The two-hour tennis lesson is free.']) {
    expect(search(question, answer)?.excerpt).toBe(answer);
  }
});

it('requires a method when a device and its effect are already in the question', () => {
  const question = 'How did Mira use the mirror to signal the boat?';
  const description = 'Mira had a mirror that could signal the boat.';
  expect(search(question, description)).toBeUndefined();
  const answer = 'By tilting the mirror, she signalled the boat.';
  expect(search(question, 'Mira climbed the rocks. ' + answer)?.excerpt).toBe(answer);
  expect(search(question, 'Leo climbed the rocks. ' + answer)).toBeUndefined();
});

it('recognises ordinal elapsed time only when the starting event and outcome are linked', () => {
  const question = 'How many days after the storm did Nora return home?';
  const answer = 'On the third day she returned home.';
  expect(search(question, 'Nora was away during the storm. ' + answer)?.excerpt).toBe(answer);
  expect(search(question, 'Nora was away during the festival. ' + answer)).toBeUndefined();
  expect(search(question, 'Nora was away during the storm. On the third day she called home.')).toBeUndefined();
});

it('keeps a missing item distinct from a routine instruction about that item', () => {
  const question = 'What should I do if a parcel has a missing label?';
  const routine = 'Read the label on the parcel.';
  const answer = 'If the label fell off, take the parcel to the counter.';
  expect(search(question, routine)).toBeUndefined();
  expect(search(question, routine + ' ' + answer)?.excerpt).toBe(answer);
});

it('resolves a completed item within its document and a changed venue within its cue', () => {
  const question = 'Where should we submit the completed consent slips?';
  const answer = 'Submit paper slips at reception.';
  expect(search(question, 'Consent procedures\n' + answer)?.excerpt).toContain(answer);
  expect(search(question, 'Payment procedures\n' + answer)).toBeUndefined();
  const venue = 'Where are we training on Wednesday instead of the gym?';
  const update = '[2:30] Lee: Wednesday training will be at the park.';
  expect(searchTranscript(venue, '[1:00] Training on Wednesday is in the gym.')).toBeUndefined();
  expect(searchTranscript(venue, update)?.excerpt).toBe(update);
});

it('recognises a named speaker offering an action without attributing requests to them', () => {
  const question = 'Who offered to pick up the spare keys?';
  const request = '[0:23] Nia: Can you collect the spare keys?';
  const answer = '[0:32] Tom: I will fetch the spare keys.';
  expect(searchTranscript(question, request)).toBeUndefined();
  expect(searchTranscript(question, '[0:30] Nia: I can return the spare keys.')).toBeUndefined();
  expect(searchTranscript(question, request + '\n' + answer)?.excerpt).toBe(answer);
});

it('requires the requested activity, object and place in the same instruction', () => {
  const question = 'Where can I buy spare filters?';
  const related = 'Replace spare filters in the garage.';
  const source = { id: 'bike', title: 'Bike care', type: 'text', content: related };
  expect(findGuestMatch(question, [source])).toMatchObject({ kind: 'related', citation: { excerpt: related } });
  expect(findGuestMatch('Where can I buy helmets?', [source])).toEqual({ kind: 'absent' });
  for (const line of [
    'Buy spare filters at noon.', 'Buy spare filters on Friday.', 'Buy spare filters in bulk.',
    'Buy spare filters and install them at the garage.', 'Buy oil at the garage and replace spare filters.',
    'Do not buy spare filters at the garage.',
  ]) expect(search(question, line)).toBeUndefined();
  const answer = 'Spare filters are sold at the repair desk.';
  expect(search(question, related + '\n\n' + answer)?.excerpt).toBe(answer);
  expect(search('Where can I rent skates?', 'Rent skates near the rink.')?.excerpt).toBe('Rent skates near the rink.');
});

it('keeps an unanswered quantity out of the supported pool while preserving the referenced item', () => {
  const content = 'The rescue boat carries life jackets and two flares.';
  const sources = [{ id: 'boat', title: 'Safety', type: 'pdf', content }];
  const question = 'How many life jackets does the rescue boat carry?';
  expect(findGuestMatch(question, sources)).toMatchObject({ kind: 'related', citation: { excerpt: content } });
  expect(findGuestPassages(question, sources)).toHaveLength(0);
});

it('starts a contrasting demonstration at its own cue and keeps the explanation', () => {
  const first = '[0:14] For tiles, always use a coarse brush.';
  const second = '[0:45] Wipe delicate glass with cotton instead.';
  const reason = '[1:02] A brush can scratch the glass.';
  const content = [first, second, reason].join('\n');
  expect(searchTranscript('What brush should we use when wiping tiles?', content)?.excerpt).toBe(first);
  expect(searchTranscript("Why don't we use a brush for delicate glass?", content)).toMatchObject({
    excerpt: second + '\n' + reason, chunk_lines_from: 2, chunk_lines_to: 3,
  });
});

it('links a singular short noun and present verb to the plural and irregular past', () => {
  const answer = 'Volunteers built the huts.';
  expect(search('Who builds the hut?', answer)).toMatchObject({ excerpt: answer });
});

it('looks for a quantity attached to the requested item, not a date or a different count', () => {
  const question = 'How many seats are in the first aid van?';
  const mention = '[2:30] The first aid van has seats and 12 blankets.';
  expect(searchTranscript(question, mention)).toBeUndefined();
  const answer = '[2:44] The first aid van has six seats.';
  expect(searchTranscript(question, answer)).toMatchObject({ excerpt: answer });
  const pumps = 'Two pumps supplied the reserve tank.';
  expect(search('How many pumps supplied the reserve tank?', pumps)).toMatchObject({ excerpt: pumps });
  expect(search('How many pumps supplied the reserve tank?', 'Pumps supplied the reserve tank for 8 hours.')).toBeUndefined();
});

it('requires both the requested property and its object before returning matching context', () => {
  const question = 'What grade of steel did the builders use for the footbridge?';
  const mention = 'The builders used steel for the footbridge.';
  expect(search(question, mention)).toBeUndefined();
  const answer = 'The builders used grade 304 steel for the footbridge.';
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('keeps a nearby explanation of a past event without a connecting phrase', () => {
  const question = 'Why did the crew cancel the crossing?';
  const first = 'The crew cancelled the crossing.';
  const reason = 'A tree had fallen across the path.';
  const transcript = '[1:02] ' + first + '\r\n[1:07] ' + reason;
  expect(searchTranscript(question, transcript)).toMatchObject({ excerpt: transcript, chunk_lines_to: 2 });
  expect(search(question, first + '\n' + reason)).toMatchObject({ excerpt: first + '\n' + reason });
  expect(search(question, first + '\n\n' + reason)).toMatchObject({ excerpt: first });
  expect(search(question, first + '\nNext we visited the other site.')).toMatchObject({ excerpt: first });
  expect(search(question, first + '\nPlease read the next page.')).toMatchObject({ excerpt: first });
});

it('includes the answer after a short request for clarification in dialogue', () => {
  const text = 'What did the tenants request?\r\n\r\nWhat did they ask?\r\n\r\nThey wanted better lighting.';
  expect(search('What lighting did the tenants request?', text)).toMatchObject({
    excerpt: text, chunk_lines_from: 1, chunk_lines_to: 5,
  });
});

it('links complementary evidence in a question and its reply without requiring the narrator to repeat a name', () => {
  const introduction = 'Jules has authority at the firm.\r\n\r\n';
  const answer = 'What is a federation?\r\n\r\nIts members have authority.';
  for (const question of ['Who has authority in a federation according to Jules?', 'According to Jules, who has authority in a federation?']) {
    expect(search(question, introduction + answer)).toMatchObject({
      excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 5,
    });
  }
  expect(search('Who has authority in a federation?', answer.replace('?', '.'))).toBeUndefined();
  expect(search('Who has authority in a federation?', answer.replace('Its members have authority.', 'Who has authority?'))).toBeUndefined();
});

it('includes an immediate consequence of ignoring an instruction, without following unrelated steps', () => {
  const question = 'Why should I rinse the filter gently?';
  const first = '[0:40] Rinse the filter gently.';
  for (const reason of ['Too much force could damage the filter.', 'Otherwise it might crack.']) {
    const excerpt = first + '\r\n[0:44] ' + reason;
    expect(searchTranscript(question, excerpt + '\r\n[0:55] Dry it.')).toMatchObject({
      excerpt, chunk_lines_from: 1, chunk_lines_to: 2,
    });
  }
  for (const unrelated of ['Next we can assemble the filter.', 'You can hang the filter up.', 'The lid may need a wash.']) {
    expect(searchTranscript(question, first + '\n[0:44] ' + unrelated)).toMatchObject({ excerpt: first });
  }
  expect(searchTranscript(question, first + '\n[3:30] It could crack.')).toMatchObject({ excerpt: first });
});

it('requires an identification for a role, including when a different person or place is mentioned nearby', () => {
  const question = 'Who was the captain on the voyage?';
  for (const mention of ['Mina waved to the captain on the voyage.', 'The captain was absent on the voyage.',
    'Who was the captain on the voyage?', 'We saw the captain.\nSal booked the voyage.']) {
    expect(search(question, mention)).toBeUndefined();
  }
  for (const excerpt of ['Mina was the captain on the voyage.', 'The captain on the voyage was Mina.',
    'Mina, the captain, led the voyage.', 'The captain, Mina, led the voyage.']) {
    expect(search(question, excerpt)).toMatchObject({ excerpt });
  }
  expect(search('Who was the lead violinist?', 'Lead violinist: Zara')).toMatchObject({ excerpt: 'Lead violinist: Zara' });
});

it('favours the question after a lead-in and a named destination over future tense', () => {
  const definition = 'The relief valve controls the pressure.';
  expect(search('In the workshop manual, what does the relief valve control?',
    'The workshop manual covers the controls.\n\n' + definition)).toMatchObject({ excerpt: definition });
  const travel = 'The crew went to Arles after the parade.';
  expect(search('Where did the crew go after the parade?',
    'The crew were going to explain the parade.\n\n' + travel)).toMatchObject({ excerpt: travel });
});

it('keeps a requested measurement distinct from a different measurement at the same site', () => {
  const question = 'What was the indoor temperature reading at the western greenhouse on Sunday?';
  const site = '[0:12] On Sunday we visited the western greenhouse.';
  const wrong = '[0:32] The outdoor temperature reading was 12 degrees.';
  const answer = '[0:45] The indoor temperature reading was 22 degrees.';
  expect(searchTranscript(question, [site, wrong].join('\n'))).toBeUndefined();
  expect(searchTranscript(question, [site, wrong, answer].join('\n'))).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 3, excerpt: answer,
  });
});

it('requires a compound field while allowing a progressive verb before a preposition', () => {
  const question = 'What is the tracking code of the crate from the harbour depot?';
  const mention = 'Asha was carrying the crate from the harbour depot.';
  const answer = 'The tracking code of the crate from the harbour depot is B37.';
  expect(search(question, mention)).toBeUndefined();
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({ excerpt: answer });
  expect(search('What was Asha carrying from the harbour depot?', mention)).toMatchObject({ excerpt: mention });
});

it('ties the name of a possession to its owner or the attributed speaker', () => {
  const question = 'What is the name of Rosa’s boat?';
  const other = 'Rosa watched as Jules said, “Argo is my boat.”';
  const answer = 'Rosa replied with a smile:\r\n“Petrel’s our boat.';
  expect(search(question, other)).toBeUndefined();
  expect(search(question, other + '\r\n\r\n' + answer + ' We sail every weekend.”')).toMatchObject({
    excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 4,
  });
  expect(search(question, 'Rosa’s boat is named Petrel.')).toBeDefined();
});

it('checks who performs a progressive action and whether the object is given', () => {
  const question = 'What was Omar painting when the visitors arrived?';
  const distractors = [
    'Omar was talking when the visitors arrived.',
    'Omar was painting again when the visitors arrived.',
    'Omar was not painting a portrait when the visitors arrived.',
    'Omar watched the visitors painting a mural.',
  ].join('\n\n');
  const answer = 'The guide pointed to Omar, who was sitting on a stool, carefully painting a landscape.';
  expect(search(question, distractors)).toBeUndefined();
  expect(search(question, distractors + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('keeps a pronoun continuation that gives the objects held by an identified speaker', () => {
  const question = 'What was the coach carrying when she arrived?';
  const start = 'Our guest was the coach.';
  const end = 'She arrived with a towel in one hand and a whistle in the other.';
  expect(search(question, start + ' A neighbour arrived with a towel in one hand.')).toBeUndefined();
  expect(search(question, start + '\n\n' + end)).toBeUndefined();
  expect(search(question, start + '\n' + end)).toMatchObject({
    excerpt: start + '\n' + end, chunk_lines_from: 1, chunk_lines_to: 2,
  });
  expect(search(question, 'The coach carried a towel.')).toBeDefined();
});

it('preserves the complete numbered quotation across sentences and soft wraps', () => {
  const question = 'Can you quote Article Twenty-one from the club handbook?';
  const heading = 'They read out “Article\r\nTwenty-one.';
  const answer = heading + ' Bring protective goggles. Wear them at all times.”';
  expect(search(question, heading + '”')).toBeUndefined();
  expect(search(question, answer + ' A different clause follows.')).toMatchObject({
    excerpt: answer, chunk_lines_from: 1, chunk_lines_to: 2,
  });
});

it('requires content after a numbered heading and ignores references to it', () => {
  const question = 'Quote Section 12.';
  const mention = 'The committee discussed Section 12 at length.';
  const answer = 'Section 12. Keep the north gate locked.';
  expect(search(question, mention + '\n\nSection 12.')).toBeUndefined();
  expect(search(question, mention + '\n\n' + answer)).toMatchObject({ excerpt: answer });
});

it('includes an immediate explanation in the next timed cue and keeps exact CRLF coordinates', () => {
  const question = 'Why did the school postpone the concert?';
  const first = '[1:00:51] The school postponed the concert.';
  const reason = '[1:01:05] The hall flooded, so we had to leave.';
  const quote = first + '\r\n' + reason;
  expect(searchTranscript(question, '## Introduction\r\n' + quote + '\r\n[1:01:20] Next topic.')).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 3, excerpt: quote,
  });
  for (const other of [reason.replace('1:01:05', '1:07:05'), reason.replace('1:01:05', '0:05'), '[1:01:07] Next topic.']) {
    expect(searchTranscript(question, first + '\n' + other)).toMatchObject({ excerpt: first, chunk_lines_to: 1 });
  }
  const explained = first.slice(0, -1) + ' because of flooding.';
  expect(searchTranscript(question, explained + '\n' + reason)).toMatchObject({ excerpt: explained });
  expect(searchTranscript('What did the school postpone?', quote)).toMatchObject({ excerpt: first });
});

it('ranks a specific name with an irregular verb over common words and preserves the original wording', () => {
  const query = 'Which instrument did Lucinda choose for her first concert?';
  const answer = 'Lucinda chose a clarinet.';
  const distraction = 'An instrument was needed for the first concert.';
  const text = (distraction + '\n\n').repeat(12) + answer;
  expect(search(query, text)).toMatchObject({ chunk_lines_from: 25, chunk_lines_to: 25, excerpt: answer });
});

it('matches a repeated pattern with intervening words and an inflected verb', () => {
  const query = 'What is the advantage of each station doing just one check each?';
  const answer = 'Each team does one inspection each morning, so faults are caught early.';
  expect(search(query, answer)).toMatchObject({ excerpt: answer });
});

it.each([
  ["What's the name of the rescue dog?", 'The rescue dog arrived on Tuesday.', 'The rescue dog was named Willow.'],
  ['How old is the apprentice?', 'The apprentice arrived 17 hours ago.', 'The apprentice is seventeen years old.'],
  ['At what age did the artist retire?', 'The artist retired in 2002.', 'The artist retired at the age of 63.'],
])('checks the requested fact before quoting an answer for %s', (query, detail, answer) => {
  expect(search(query, detail)).toBeUndefined();
  expect(search(query, detail + '\n\n' + answer)).toMatchObject({ chunk_lines_from: 3, excerpt: answer });
});

it('includes a reply across printed paragraph breaks without crossing to an unrelated topic or cue', () => {
  const question = 'Can visitors enter the enclosure?';
  const answer = question + '\r\n\r\nNo.\r\n\r\nThey must remain on the path.';
  expect(search(question, answer + '\r\n\r\nThe gates close at dusk.')).toMatchObject({
    chunk_lines_from: 1, chunk_lines_to: 5, excerpt: answer,
  });
  expect(search(question, question + '\n\nThe gates close at dusk.')).toMatchObject({ chunk_lines_to: 1 });
  expect(searchTranscript(question, '[0:32] ' + question + '\n[0:49] No.')).toMatchObject({ chunk_lines_to: 1 });
});

it('offers bounded ranked alternatives for local reranking with the same top result', () => {
  const sources = Array.from({ length: 25 }, (_, index) => ({
    id: String(index), title: 'Guide', type: 'pdf', content: 'The gallery is open on weekdays.',
  }));
  const question = 'When is the gallery open?';
  const ranked = findGuestPassages(question, sources);
  expect(ranked).toHaveLength(5);
  expect(ranked[0]).toEqual(findGuestPassage(question, sources));
  expect(ranked.map(item => item.citation_id)).toEqual([1, 2, 3, 4, 5]);
  expect(findGuestPassages(question, sources, 1000)).toHaveLength(20);
  expect(findGuestPassages(question, sources, 0)).toEqual([]);
});

it.each([
  ['What material is the cover the technician repaired?', 'The technician repaired the cover.', 'The cover material is aluminium.'],
  ['What are the dimensions of the shelves in the archive?', 'The dimensions of the shelves in storage are listed.', 'The archive shelves have dimensions of 5 by 2 metres.'],
  ['What two ingredients did Nora combine to decorate the cake?', 'Nora used a combination of spices.', 'Nora made a combination of sugar and cinnamon.'],
])('requires evidence for the requested detail in %s', (question, related, answer) => {
  expect(search(question, related)).toBeUndefined();
  expect(search(question, related + '\n\n' + answer)).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 3, excerpt: answer,
  });
});

it.each([
  'She relieved the shops of their parcels and shipped them to Lima.',
  'The courier sent the shops’ parcels to Lima.',
  'The courier sent parcels from the shops to Lima.',
])('keeps the direction of a transfer when matching %s', answer => {
  const question = 'What did the courier do with the parcels she collected from the shops?';
  const reverse = 'The shops collected parcels from the courier.';
  expect(search(question, reverse)).toBeUndefined();
  expect(search(question, reverse + '\r\n\r\n' + answer)).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 3, excerpt: answer,
  });
});

it('keeps a condition in the answer with its line breaks but stops before a new paragraph', () => {
  const rule = 'Cyclists cannot enter the tunnel.';
  const exception = 'This, however, changes after\r\nsix on Fridays.';
  const answer = rule + '\r\n' + exception;
  const question = 'When can cyclists enter the tunnel?';
  expect(search(question, 'Rules\r\n\r\n' + answer + ' Next item.')).toMatchObject({
    chunk_lines_from: 3, chunk_lines_to: 5, excerpt: answer,
  });
  expect(search(question, rule + '\n\n' + exception)).toMatchObject({ chunk_lines_to: 1, excerpt: rule });
});

it('matches regular verb forms in both directions and prefers an exact mention', () => {
  const shorter = 'Seal the wooden boxes.';
  const longer = 'We sealed the wooden box.';
  expect(search('sealed boxes', shorter)).toMatchObject({excerpt: shorter});
  expect(search('seal boxes', longer)).toMatchObject({excerpt: longer});
  expect(search('sealed box', shorter + '\n\n' + longer)).toMatchObject({excerpt: longer, chunk_lines_from: 3});
});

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

it('distinguishes a compensation rule from an exact amount and checks both parties', () => {
  const rule = 'Trainees are paid by the guild. Trainees receive pay sufficient to cover travel costs from the guild.';
  const question = 'How much are trainees paid by the guild?';
  expect(search(question, rule)).toMatchObject({ excerpt: rule.split('. ')[1] });
  expect(search('How much exactly are trainees paid by the guild?', rule)).toBeUndefined();
  expect(search(question, 'Tutors are paid $35 by the guild.')).toBeUndefined();
  expect(search(question, 'They are paid $35 by the guild.')).toBeUndefined();
  expect(search(question, 'Trainees are paid $35 by the council.')).toBeUndefined();
  const answer = 'Trainees are paid $35 by the guild.';
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it('requires both the requested action and an identified actor in the passage', () => {
  const question = 'Who repaired the copper valve?';
  for (const missing of [
    'The copper valve is in the shed.', 'The copper valve was repaired in May.',
    'The copper valve was repaired by an unknown contractor.', 'Nobody repaired the copper valve.',
    'The copper valve was recently repaired.', 'The copper valve was repaired by someone.',
    'Sana repaired the engine. The copper valve is in storage.', question,
  ]) expect(search(question, missing)).toBeUndefined();
  for (const answer of ['Sana repaired the copper valve.', 'The copper valve was repaired by Sana.']) {
    expect(searchTranscript(question, '[0:05] An engine is in the shed.\n[0:15] ' + answer)).toMatchObject({
      chunk_lines_from: 2, chunk_lines_to: 2, excerpt: '[0:15] ' + answer,
    });
  }
});

it('checks a condition in the same instruction and ignores other contingencies', () => {
  const question = 'Where should we board the shuttle if the east gate closes?';
  const opening = 'Board the shuttle at the park. If the west gate closes, board the shuttle at the bank.';
  const answer = 'If the east gate closes, board the shuttle at the factory.';
  expect(search(question, opening)).toBeUndefined();
  expect(search(question, 'If the east gate closes, show your ID.')).toBeUndefined();
  expect(search(question, opening + '\n' + answer)).toMatchObject({ excerpt: answer, chunk_lines_from: 2 });
  expect(search('Where do we store the seedlings if it snows?', 'Store the seedlings outside.')).toBeUndefined();
  const alternative = 'In snowy conditions, store the seedlings inside the greenhouse.';
  expect(search('Where do we store the seedlings if it snows?', 'Store the seedlings outside. ' + alternative))
    .toMatchObject({ excerpt: alternative });
});

it('pairs an imperative with the immediately preceding condition and preserves its lines', () => {
  const question = 'What should I attach to the form if I request reimbursement?';
  const condition = 'Use the blue form to request reimbursement.';
  const step = 'Attach all original receipts.';
  expect(search(question, condition + '\r\n' + step)).toMatchObject({
    excerpt: condition + '\r\n' + step, chunk_lines_from: 1, chunk_lines_to: 2,
  });
  expect(search(question, condition + ' Keep your receipts.')).toBeUndefined();
  expect(search(question, condition + '\n\n' + step)).toBeUndefined();
  expect(search(question, condition + ' Attach an ID if you request leave.')).toBeUndefined();
});

it('recognises a change of plan anchored in the same narrative', () => {
  const question = 'How did the orchestra ultimately reach the festival?';
  const setup = 'The festival was a long way away. Our bus broke down.';
  const answer = 'The orchestra took a train instead.';
  expect(search(question, setup + '\n' + answer)).toMatchObject({
    chunk_lines_from: 2, chunk_lines_to: 2, excerpt: answer,
  });
  expect(search(question, setup + ' The conductor took a train instead.')).toBeUndefined();
  expect(search(question, setup + '\n\n' + answer)).toBeUndefined();
  expect(search(question, 'The orchestra performed a different concerto instead.')).toBeUndefined();
});

it('requires evidence of contents tied to the requested object', () => {
  const question = 'What was inside the silver case the curator received?';
  for (const unrelated of [
    'The curator received the silver case on Monday.',
    'An oak chest contained the silver case.',
    'The curator looked inside the silver case.',
    'The silver case was inside an oak chest.',
    'The silver case was locked. The brass case held a medal.',
  ]) expect(search(question, unrelated)).toBeUndefined();
  for (const answer of [
    'The silver case held an ivory key.',
    'Inside the silver case was a medal.',
    'A map was in the silver case.',
  ]) expect(search(question, answer)).toMatchObject({ excerpt: answer });
});

it('requires a clock reading for the requested activity and ignores transcript cues', () => {
  const question = 'What time does the ferry depart on Fridays?';
  for (const unrelated of [
    '[8:10] The ferry departs on Fridays.',
    '[0:14] The ferry returns at noon on Fridays.',
    '[1:22] The ferry departs on Fridays. The coach departs at 11:45.',
    '[3:12] The ferry departs at 7 am on Mondays.',
  ]) expect(searchTranscript(question, unrelated)).toBeUndefined();
  for (const time of ['10:45', '8 am', 'noon', 'nine']) {
    const answer = '[2:15] The ferry departs at ' + time + ' on Fridays.';
    expect(searchTranscript(question, answer)).toMatchObject({ excerpt: answer });
  }
});

it('distinguishes adjacency from a transition to the next topic in captions', () => {
  const answer = '[2:07] Keep the wrench beside the spare tyre.';
  expect(searchTranscript('What do we keep next to the spare tyre?', '[1:55] Next we check the tyre pressure.\n' + answer))
    .toMatchObject({ excerpt: answer, chunk_lines_from: 2, chunk_lines_to: 2 });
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

it('follows a short clarification back to the person introduced by role', () => {
  const question = 'Which engineer inspects the bearings and seals?';
  const first = 'Mara, the shift engineer, has two checks.';
  const answer = 'She inspects the bearings and seals.';
  for (const prompt of ['What are they?', '“Which are they?” she asked.']) {
    const exchange = [first, prompt, answer].join('\r\n\r\n');
    expect(search(question, 'Maintenance.\r\n\r\n' + exchange + ' Other notes follow.')).toMatchObject({
      chunk_lines_from: 3, chunk_lines_to: 7, excerpt: exchange,
    });
  }
  for (const prompt of ['What time does the train leave?', 'A different topic.', 'Which are they?\n\n\n']) {
    expect(search(question, [first, prompt, answer].join('\n\n'))).toMatchObject({ excerpt: answer });
  }
});

it('ranks the direct action ahead of commentary that repeats a title', () => {
  const opening = 'The account of Harbor Bay describes the rescue. It mentions divers.';
  const passage = 'The divers move the injured swimmers to the raft.';
  const content = [opening, 'CHAPTER 1', passage].join('\n\n');
  expect(search('Where do divers move injured swimmers in the account of Harbor Bay?', content))
    .toMatchObject({ chunk_lines_from: 5, chunk_lines_to: 5, excerpt: passage });
});

it('prefers the topic over intensity words and keeps an adjacent justification', () => {
  const distraction = 'Gardeners are warned against too much sunlight.';
  const answer = 'Gardeners should limit watering. For excess watering starves roots of air.';
  expect(search('Why should gardeners avoid too much watering?', distraction + '\n\n' + answer))
    .toMatchObject({ chunk_lines_from: 3, chunk_lines_to: 3, excerpt: answer });
  expect(search('How much does a ticket for the market tour cost?', 'The market tour starts at noon.')).toBeUndefined();
});

it('keeps a relative clause when the requested quotation describes a relationship', () => {
  const question = 'Quote the sentence describing basalt as a volcanic rock.';
  const answer = 'We collected basalt, which is a volcanic rock, near the shore.';
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
  expect(search(question, answer.replace('is a', 'is not a'))).toBeUndefined();
});

it('requires the requested action and additional evidence for a passive question', () => {
  const question = 'What was painted on the silver panel?';
  const answer = 'A red kite was painted on the silver panel.';
  for (const unrelated of ['We cleaned the silver panel.', 'Nothing was painted on the silver panel.', 'The silver panel was painted.']) {
    expect(search(question, unrelated)).toBeUndefined();
  }
  expect(search(question, 'We cleaned the silver panel.\n\n' + answer)).toMatchObject({
    excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 3,
  });
});

it('prefers an explicit plan for the requested topic over common names and background', () => {
  const opening = 'Dana described her new workshop. Dana planned a workshop for the team.';
  const question = 'What does Dana propose for lighting in her new workshop?';
  const answer = 'For lighting we shall install a skylight above the door.';
  expect(search(question, opening + '\n\n' + answer)).toMatchObject({ excerpt: answer });
  expect(search(question, opening)).toBeUndefined();
  expect(search(question, 'Ravi described his workshop.\n\n' + answer)).toBeUndefined();
  expect(search(question, opening + '\n\nFor lighting we shall not install a skylight.')).toBeUndefined();
});

it('uses the explicit count and category only with a complete enumeration', () => {
  const question = 'Which three tools does the mechanic use in the demonstration?';
  const answer = 'These are the three tools—a wrench, a mallet, and a file.';
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
  expect(search(question, 'These are the three tools—a wrench and a file.')).toBeUndefined();
  expect(search(question, 'These are the three colours—red, green, and blue.')).toBeUndefined();
});

it('preserves a speaker’s reason across a short sequence of statements', () => {
  const question = 'Why does the guide believe the trail is unsafe?';
  const turn = 'said the guide. “The bridge looks solid, but the supports are broken! Look! It is unsafe.”';
  expect(search(question, '“Be careful!” ' + turn + ' The group left.')).toMatchObject({ excerpt: turn });
});

it('excludes publisher markers and treats a single passage as partial evidence for a comparison', () => {
  const marker = '*** END OF THE EBOOK FOREST TRAILS ***';
  expect(search('Forest trails', marker)).toBeUndefined();
  const sources = [
    { id: '1', title: 'Forest Trails', type: 'text', content: 'Hikers stop at the lodge.\n\n' + marker },
    { id: '2', title: 'The Mountain Pass', type: 'text', content: 'Hikers stop at the summit.' },
  ];
  const question = 'In Forest Trails and The Mountain Pass, where do hikers stop?';
  expect(findGuestMatch(question, sources)).toMatchObject({ kind: 'related' });
  expect(findGuestPassage(question, sources)).toBeUndefined();
  expect(findGuestPassage('Where do hikers stop in both books?', sources)).toBeUndefined();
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

it('keeps the quoted question attached to the clause that identifies it', () => {
  const excerpt = 'Nora whispered “Dónde está?” which was the first sentence in her Spanish lesson.';
  expect(search('Can you quote the Spanish sentence Nora says?', excerpt)).toMatchObject({ excerpt });
});

it('verifies the preceding question and both speakers for quoted replies', () => {
  const question = 'Quote the pilot’s full reply when the diver asks where to land.';
  const answer = '“At the pier,” the pilot said quietly, “and wait for me.”';
  const prompt = 'The diver surfaced. “Where can I land?” she asked.';
  const content = prompt + '\n\n' + answer;
  expect(search(question, content)).toMatchObject({ excerpt: answer, chunk_lines_from: 3, chunk_lines_to: 3 });
  for (const other of [content.replace('pilot', 'guard'), content.replace('land', 'swim'), content.replace('diver', 'clerk')]) {
    expect(search(question, other)).toBeUndefined();
  }
});

it('keeps an immediate first-person explanation after the speaker attribution', () => {
  const excerpt = '“Lower the rope!” said the climber. “I cannot reach the ladder!”';
  expect(search('Why does the climber tell the team to lower the rope?', excerpt)).toMatchObject({ excerpt });
});

it('requires an age for the requested role rather than an era or a nearby price', () => {
  const question = 'What exact minimum age does the guild set for becoming a pilot?';
  expect(search(question, 'In the age of steam the guild set a pilot fee of 23 coins.')).toBeUndefined();
  expect(search(question, 'Pilots work here.\n\nThe diver was aged 21.')).toBeUndefined();
  const excerpt = 'To become a pilot you must be at least 21 years old.';
  expect(search(question, excerpt)).toMatchObject({ excerpt });
});

it('recognizes two alternative guesses and a correction to the requested identity', () => {
  const question = 'What two objects did Lena mistake the lamp for in the shed?';
  const excerpt = 'In the shed Lena thought it was a jar or a vase, but it was only a lamp.';
  expect(search(question, excerpt)).toMatchObject({ excerpt });
  expect(search(question, excerpt.replace('lamp', 'hat'))).toBeUndefined();
});

it('requires both operands and does not certify two requests from one passage', () => {
  const question = 'What does Leo say two times nine is?';
  const other = 'Leo says nine is a lucky number.';
  const excerpt = 'Two times nine is eighteen.';
  expect(search(question, other)).toBeUndefined();
  expect(search(question, other + '\n\n' + excerpt)).toMatchObject({ excerpt });
  const sources = [
    { id: 'a', title: 'First', type: 'text' as const, content: excerpt },
    { id: 'b', title: 'Second', type: 'text' as const, content: 'The crew need oxygen because they work underwater.' },
  ];
  expect(findGuestPassage('What does Leo say two times nine is, and why do the crew need oxygen?', sources)).toBeUndefined();
});

it('requires a direct definition in a named lecture instead of a worked example', () => {
  const question = 'What does latency mean in the network lecture?';
  const example = '[0:11] The network pilot reduced latency to 50 milliseconds.';
  const answer = '[0:05] Latency is the delay between a request and a response.';
  expect(searchTranscript(question, example)).toBeUndefined();
  expect(searchTranscript(question, '[0:11] Latency is an example of a network metric.')).toBeUndefined();
  expect(searchTranscript(question, answer + '\n' + example)).toMatchObject({ excerpt: answer });
  expect(searchTranscript('Define latency.', answer)).toMatchObject({ excerpt: answer });
});

it('keeps a destination and the purpose of a drop-off in scope', () => {
  const question = "Where should I leave toys I'm collecting for the fair?";
  const heading = 'The fair opens tomorrow.';
  const answer = 'Drop off collected toys at the south gate.';
  expect(search(question, heading + '\n' + answer)?.excerpt).toContain(answer);
  expect(search(question, answer)).toBeUndefined();
  expect(search(question, heading + '\nDrop off collected blankets at the south gate.')).toBeUndefined();
});

it('requires the actual colour to be linked to the object that was changed', () => {
  const question = 'What color did the team actually paint the doors in the example?';
  const answer = 'The doors should be red, but the team painted them blue.';
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
  expect(search(question, 'The team should paint the doors red.')).toBeUndefined();
  expect(search(question, 'The team cleaned the doors and painted the windows red.')).toBeUndefined();
});

it('checks the category, setting and count of an exclusive list', () => {
  const question = 'Which two types of food does the guide allow in the cabin?';
  const answer = 'Soup and fruit are the only food permitted in the cabin.';
  expect(search(question, answer)).toMatchObject({ excerpt: answer });
  expect(search(question, 'Soup, rice and fruit are the only food permitted in the cabin.')).toBeUndefined();
  expect(search(question, 'Soup and fruit are the only food not permitted in the cabin.')).toBeUndefined();
  expect(search(question, 'Soup and fruit are the only food permitted in the garden.')).toBeUndefined();
});
