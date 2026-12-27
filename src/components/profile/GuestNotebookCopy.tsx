import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { API_BASE_URL } from '@/config/api';
import { exportGuestNotebooks } from '@/lib/storage/guestNotebookBackup';

function references(value: unknown) {
  if (!value || typeof value !== 'object' || !('citations' in value) || !Array.isArray(value.citations)) return [];
  return value.citations.flatMap(ref => {
    if (typeof ref?.source_id !== 'string' || !Number.isSafeInteger(ref.citation_id)) return [];
    return [{
      id: ref.citation_id, source: ref.source_id,
      excerpt: typeof ref.excerpt === 'string' ? ref.excerpt : undefined,
      from: Number.isSafeInteger(ref.chunk_lines_from) ? ref.chunk_lines_from : undefined,
    }];
  });
}

// Freeze the reviewed text only. Exclude guest identity, file paths, URLs and arbitrary metadata.
function snapshot() {
  const data = exportGuestNotebooks();
  return data.notebooks.map(book => {
    const belongs = (row: { notebook_id: string }) => row.notebook_id === book.id;
    const sources = data.sources.filter(belongs).map(({ id, title, content }) => ({ id, title, content }));
    const notes = data.notes.filter(belongs).map(({ title, content }) => ({ title, content }));
    const messages = data.chat_messages.filter(belongs).flatMap(({ message, response, citations }) => {
      const question = typeof message === 'string' ? message : message.type === 'human' ? message.content : '';
      const answer = response || (typeof message !== 'string' && message.type === 'ai' ? message.content : '');
      return [
        ...(question.trim() ? [{ role: 'user', content: question }] : []),
        ...(answer.trim() ? [{ role: 'assistant', content: answer, references: references(citations) }] : []),
      ];
    });
    return { id: book.id, title: book.title, description: book.description, sources, notes, messages };
  });
}

type Account = { id: string; displayName: string; email?: string };

function count(n: number, item: string) {
  return n + ' ' + item + (n === 1 ? '' : 's');
}

export function GuestNotebookCopy({ account }: { account: Account }) {
  const client = useQueryClient();
  const [books, setBooks] = useState<ReturnType<typeof snapshot>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  function review() {
    try {
      const library = snapshot();
      if (library.some(book => book.sources.some(source => !source.content?.trim()))) {
        setNotice('A source has no saved text. Open it as a guest before copying. No notebooks were sent.');
        return;
      }
      setBooks(library);
      setNotice('');
    } catch {
      setNotice('No guest notebooks could be read. Open guest mode in this browser to check your library.');
    }
  }

  async function copy() {
    if (busy || !books) return;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch(API_BASE_URL + '/notebooks/guest-copy', {
        method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destination: account.id, books }),
      });
      if (!response.ok) {
        if (response.status === 400) {
          setNotice('This library could not be copied. Check your guest notebooks for missing text or titles.');
          return;
        }
        if (response.status === 413) {
          setNotice('The library exceeds the 5 MB copy limit. Your guest notebooks are unchanged.');
          return;
        }
        throw new Error();
      }
      const result = await response.json();
      if (result.destination !== account.id || !Number.isInteger(result.copied) ||
          result.copied + result.skipped !== books.length) throw new Error();
      setBooks(undefined);
      setNotice('Copied ' + count(result.copied, 'notebook') + '. ' +
        (result.skipped ? 'Skipped ' + count(result.skipped, 'previously copied notebook') + '. ' : '') +
        'Your guest originals are unchanged.');
      void client.invalidateQueries({ queryKey: ['notebooks', account.id] });
    } catch {
      setNotice('Could not confirm the copy. Check your account and connection, then retry. Guest originals are unchanged.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Guest notebook copy" className="space-y-3 border-t pt-4 text-sm">
      {!books ? (
        <Button type="button" className="w-full min-h-11 whitespace-normal" variant="outline" onClick={review}>
          Review guest notebooks to copy
        </Button>
      ) : (
        <>
          <p className="break-words">Copy to <strong>{account.email || account.displayName}</strong> on this server?</p>
          <p>{count(books.length, 'notebook')} · {count(books.reduce((n, b) => n + b.sources.length, 0), 'text source')} ·{' '}
            {count(books.reduce((n, b) => n + b.notes.length, 0), 'note')} ·{' '}
            {count(books.reduce((n, b) => n + b.messages.length, 0), 'chat message')}</p>
          <ul className="list-disc pl-5 break-words">{books.map(book => <li key={book.id}>{book.title}</li>)}</ul>
          <p>Only copy work you own. Original files and audio are excluded. Guest originals and usage stay unchanged.
            Already copied notebooks are skipped, including later edits.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => { setBooks(undefined); setNotice(''); }}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={copy}>{busy ? 'Copying…' : 'Copy to account'}</Button>
          </div>
        </>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
