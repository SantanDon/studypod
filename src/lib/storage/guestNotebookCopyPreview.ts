import { exportGuestNotebooks } from './guestNotebookBackup';
import { guestCitationLine } from '../../../backend/src/routes/guestCitationLine.js';

// Keep these limits and passage matching in sync with backend/src/routes/guestNotebookCopy.js.
const maxBytes = 5 * 1024 * 1024;
const maxScan = 128 * 1024 * 1024;

function citationRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.map((): null => null); // Legacy lists lack a citation envelope.
  if (!value || typeof value !== 'object' || !('citations' in value)) return [];
  return Array.isArray(value.citations) ? value.citations : value.citations == null ? [] : [null];
}

// Read once. Keep guest identity, file paths, URLs and arbitrary metadata out of the copy.
export function reviewGuestBooks() {
  const data = exportGuestNotebooks();
  return data.notebooks.map(book => {
    const belongs = (row: { notebook_id: string }) => row.notebook_id === book.id;
    const sources = data.sources.filter(belongs).map(({ id, title, content }) => ({ id, title, content }));
    const notes = data.notes.filter(belongs).map(({ title, content }) => ({ title, content }));
    let issue = '';
    if (!book.title.trim() || sources.some(source => !source.title.trim())) {
      issue = 'Add the missing notebook or source title in guest mode.';
    } else if (sources.some(source => !source.content?.trim())) {
      issue = 'A source has no saved text. Open it in guest mode first.';
    } else if (notes.length > 200) {
      issue = 'This notebook exceeds the limit of 200 notes.';
    }

    let scanned = 0, transferCost = 0, omitted = 0;
    const messages = data.chat_messages.filter(belongs).flatMap(({ message, response, citations }) => {
      const question = typeof message === 'string' ? message : message.type === 'human' ? message.content : '';
      const answer = response || (typeof message !== 'string' && message.type === 'ai' ? message.content : '');
      const rows = citationRows(citations);
      const hasAnswer = !!answer.trim();
      const references = rows.flatMap(row => {
        if (issue || !hasAnswer || !row || typeof row !== 'object') return [];
        const ref = row as Record<string, unknown>;
        const id = ref.citation_id;
        const excerpt = ref.excerpt;
        const source = sources.find(item => item.id === ref.source_id);
        if (!source || source.title.length > 1024 || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 ||
            typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 16384) return [];
        const cost = source.title.length + source.content.length;
        scanned += cost;
        if (scanned > maxScan) {
          issue = 'This notebook exceeds the citation review limit.';
          return [];
        }
        const from = guestCitationLine(source.content, excerpt, ref.chunk_lines_from);
        if (from === null) return [];
        transferCost += cost;
        return [{ id, source: source.id, excerpt, from }];
      });
      omitted += rows.length - references.length;
      if (!issue && references.length > 6) issue = 'An answer has more than 6 matching citations.';
      return [
        ...(question.trim() ? [{ role: 'user', content: question }] : []),
        ...(hasAnswer ? [{ role: 'assistant', content: answer, references }] : []),
      ];
    });
    if (!issue && messages.length > 120) issue = 'This notebook exceeds the limit of 120 chat messages.';
    const payload = { id: book.id, title: book.title, description: book.description, sources, notes, messages };
    return { payload, issue, omitted, transferCost, selected: !issue };
  });
}

export function previewGuestCopy(destination: string, library: ReturnType<typeof reviewGuestBooks>) {
  const selected = library.filter(row => row.selected && !row.issue);
  const books = selected.map(row => row.payload);
  const body = JSON.stringify({ destination, books });
  const bytes = new TextEncoder().encode(body).byteLength;
  const omitted = selected.reduce((total, row) => total + row.omitted, 0);
  const scan = selected.reduce((total, row) => total + row.transferCost, 0);
  const issue = !books.length ? 'Select a notebook to copy.'
    : bytes > maxBytes ? 'Over the 5 MiB limit. Select fewer notebooks or reduce the size in guest mode.'
    : scan > maxScan ? 'Too many citation checks. Copy fewer notebooks at a time.' : '';
  return { destination, books, body, bytes, omitted, issue };
}
