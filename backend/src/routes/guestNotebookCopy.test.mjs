// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { guestCopyHandler } from './guestNotebookCopy.js';
import { guestCitationLine } from './guestCitationLine.js';

test('matches the exact repeated line, repairs unique excerpts and skips ambiguous citations', () => {
  const text = 'A tray\nBlue\nAnother tray\nBlue';
  assert.equal(guestCitationLine(text, 'tray', 3), 3);
  assert.equal(guestCitationLine(text, 'tray', 2), null);
  assert.equal(guestCitationLine(text, 'tray', 99), null);
  assert.equal(guestCitationLine(text, 'tray'), null);
  assert.equal(guestCitationLine(text, 'Another tray\nBlue', 99), 3);
  assert.equal(guestCitationLine(text, 'red', 1), null);
});

const book = {
  id: 'guest_book', title: 'Cedar',
  sources: [{ id: 'tray', title: 'Cedar.txt', content: 'Blue\nSeventeen trays', url: 'ignored' }],
  notes: [{ title: 'Summary', content: 'Count the trays' }],
  messages: [
    { role: 'user', content: 'How many?' },
    { role: 'assistant', content: 'Seventeen [1]', references: [
      { id: 1, source: 'tray', excerpt: 'Seventeen trays', from: 2 },
      { id: 2, source: 'missing', excerpt: 'unrelated' },
    ] },
  ],
};
const body = { destination: 'new-account', books: [book] };
async function send(db, payload = body, authMethod = 'jwt', userId = 'new-account') {
  const res = { code: 200, sendStatus(code) { return this.status(code); }, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
  await guestCopyHandler(async () => db)({ body: payload, user: { userId, authMethod }, is: () => true }, res);
  return res;
}

test('rejects switched accounts, guests, API keys and invalid input before DB access', async () => {
  assert.equal((await send(null, { ...body, extra: 'x'.repeat(5 * 1024 * 1024) })).code, 413);
  const expensive = { ...book, sources: [{ ...book.sources[0], content: 'x'.repeat(1024 * 1024) }],
    messages: Array(120).fill({ ...book.messages[1], references: Array(2).fill(book.messages[1].references[0]) }) };
  assert.equal((await send(null, { ...body, books: [expensive] })).code, 400);
  for (const method of ['guest', 'api_key']) assert.equal((await send(null, body, method)).code, 403);
  assert.equal((await send(null, body, 'jwt', 'different')).code, 403);
  assert.equal((await send(null, { ...body, books: [book, book] })).code, 400);
  assert.equal((await send(null, { ...body, books: [{ ...book, sources: [{ id: 'abc' }] }] })).code, 400);
});

test('transaction copies account text, maps citations, protects changed copies and rolls back on failed child', async t => {
  const client = createClient({ url: 'file::memory:?cache=shared' });
  t.onTestFinished(() => client.close());
  const db = drizzle(client);
  await client.executeMultiple([
    'CREATE TABLE notebooks(id TEXT PRIMARY KEY,user_id,title,description,example_questions,generation_status,icon,join_code,created_at,updated_at)',
    'CREATE TABLE sources(id TEXT PRIMARY KEY,notebook_id,user_id,title,type,content,url,metadata,file_path,file_size,processing_status,created_at,updated_at)',
    "CREATE TABLE notes(id TEXT PRIMARY KEY,notebook_id,user_id,author_id,content CHECK(content != 'fail'),version,created_at,updated_at)",
    'CREATE TABLE chat_messages(id TEXT PRIMARY KEY,notebook_id,user_id,role,content,grounded_sources,created_at)',
  ].join(';'));
  const all = async table => (await client.execute('SELECT * FROM ' + table + ' ORDER BY created_at')).rows;
  const failure = { ...book, id: 'second', notes: [{ title: '', content: 'fail' }] };
  assert.equal((await send(db, { ...body, books: [book, failure] })).code, 500);
  for (const table of ['notebooks', 'sources', 'notes', 'chat_messages']) assert.equal((await all(table)).length, 0);
  assert.deepEqual((await send(db)).data, { destination: body.destination, copied: 1, skipped: 0 });
  await client.execute("UPDATE notebooks SET title = 'Account edit'");
  assert.equal((await send(db)).data.skipped, 1);
  const [saved] = await all('notebooks');
  assert.equal(saved.title, 'Account edit');
  assert.equal(saved.user_id, body.destination);
  assert.notEqual(saved.id, book.id);
  const sources = await all('sources');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].content, book.sources[0].content);
  assert.equal(sources[0].url, null);
  assert.equal(sources[0].notebook_id, saved.id);
  assert.notEqual(sources[0].id, 'tray');
  assert.deepEqual((await all('notes')).map(note => note.content), ['# Summary\n\nCount the trays']);
  const messages = await all('chat_messages');
  assert.deepEqual(messages.map(message => message.content), ['How many?', 'Seventeen [1]']);
  const refs = JSON.parse(messages[1].grounded_sources).citations;
  assert.equal(refs.length, 1);
  assert.equal(refs[0].source_id, sources[0].id);
  assert.equal(refs[0].chunk_lines_from, 2);
});
