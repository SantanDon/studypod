import { v4, v5 } from 'uuid';
import * as schema from '../db/schema.js';

const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const text = value => typeof value === 'string' && !!value.trim();
const list = (items, limit) => Array.isArray(items) && items.length <= limit;
const distinct = rows => new Set(rows.map(row => row?.id)).size === rows.length;

function valid(books) {
  // Bound repeated citation scans across the whole import, even for tiny excerpts.
  let remaining = 128 * 1024 * 1024;
  const withinBudget = (book, ref) => {
    const source = book.sources.find(row => row.id === ref.source);
    if (source && (source.title.length > 1024 || (text(ref.excerpt) && ref.excerpt.length > 16384))) return false;
    if (source) remaining -= source.content.length + source.title.length;
    return remaining >= 0;
  };
  return list(books, 3) && books.length && distinct(books) && books.every(book =>
    id(book?.id) && text(book.title) && (book.description == null || typeof book.description === 'string') &&
    list(book.sources, 6) && distinct(book.sources) && book.sources.every(source =>
      id(source?.id) && text(source.title) && text(source.content)) &&
    list(book.notes, 200) && book.notes.every(note =>
      typeof note?.title === 'string' && typeof note.content === 'string') &&
    list(book.messages, 120) && book.messages.every(message =>
      ['user', 'assistant'].includes(message?.role) && text(message.content) &&
      (message.references === undefined || (list(message.references, 6) &&
        message.references.every(ref => id(ref?.source) && Number.isSafeInteger(ref.id) && ref.id > 0 && withinBudget(book, ref))))));
}

// Remap only citations with a matching passage in this notebook. Never accept
// client-supplied account source IDs, file paths, links or trust metadata.
function grounding(message, sources) {
  const citations = [];
  for (const ref of message.references ?? []) {
    const source = sources.get(ref.source);
    if (!source || !text(ref.excerpt)) continue;
    const from = Number.isSafeInteger(ref.from) && ref.from > 0 ? ref.from : 1;
    let offset = 0;
    for (let line = 1; line < from; line++) {
      offset = source.content.indexOf('\n', offset) + 1;
      if (!offset) break;
    }
    let index = source.content.indexOf(ref.excerpt, offset);
    if (index < 0) index = source.content.indexOf(ref.excerpt);
    if (index < 0) continue;
    let start = 1;
    for (let pos = 0; pos < index; pos++) if (source.content[pos] === '\n') start++;
    citations.push({
      citation_id: ref.id, source_id: source.id, source_title: source.title, source_type: source.type,
      excerpt: ref.excerpt, chunk_lines_from: start, chunk_lines_to: start + ref.excerpt.split('\n').length - 1,
    });
  }
  return JSON.stringify({ version: 1, sourceIds: [...new Set(citations.map(row => row.source_id))], citations });
}

async function copyBook(tx, userId, book) {
  const notebookId = v5(JSON.stringify(['studypod-guest-copy-v1', userId, book.id]), v5.URL);
  // Claim the destination once. Any child failure rolls this claim back too.
  const inserted = await tx.insert(schema.notebooks).values({
    id: notebookId, userId, title: book.title, description: book.description, generationStatus: 'completed',
  }).onConflictDoNothing({ target: schema.notebooks.id }).returning({ id: schema.notebooks.id });
  if (!inserted.length) return false;
  const sources = new Map(book.sources.map(source => [source.id, {
    id: v4(), userId, notebookId, title: source.title, type: 'text',
    content: source.content, processingStatus: 'completed',
  }]));
  if (sources.size) await tx.insert(schema.sources).values([...sources.values()]);
  if (book.notes.length) await tx.insert(schema.notes).values(book.notes.map(note => ({
    id: v4(), userId, notebookId, authorId: userId,
    content: note.title.trim() ? '# ' + note.title.trim() + '\n\n' + note.content : note.content,
  })));
  if (book.messages.length) {
    const now = Date.now();
    await tx.insert(schema.chatMessages).values(book.messages.map((message, index) => ({
      id: v4(), userId, notebookId, role: message.role, content: message.content,
      groundedSources: message.role === 'assistant' ? grounding(message, sources) : null,
      // Account history orders by whole seconds. Preserve the reviewed sequence.
      createdAt: new Date(now - (book.messages.length - 1 - index) * 1000),
    })));
  }
  return true;
}

export function guestCopyHandler(getDatabase) {
  return async (req, res) => {
    const userId = req.user?.userId;
    if (!userId || req.user.authMethod !== 'jwt' || req.body?.destination !== userId) {
      return res.status(403).json({ error: 'Check your signed-in account before copying.' });
    }
    if (!req.is('application/json')) return res.sendStatus(415);
    if (Buffer.byteLength(JSON.stringify(req.body)) > 5 * 1024 * 1024) return res.sendStatus(413);
    const { books } = req.body;
    if (!valid(books)) return res.status(400).json({ error: 'Invalid guest library.' });
    try {
      const db = await getDatabase();
      const copied = await db.transaction(async tx => {
        let count = 0;
        for (const book of books) if (await copyBook(tx, userId, book)) count++;
        return count;
      });
      return res.json({ destination: userId, copied, skipped: books.length - copied });
    } catch {
      return res.status(500).json({ error: 'Could not save guest notebooks.' });
    }
  };
}
