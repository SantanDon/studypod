import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { API_BASE_URL } from '@/config/api';
import { previewGuestCopy, reviewGuestBooks } from '@/lib/storage/guestNotebookCopyPreview';

type Account = { id: string; displayName: string; email?: string };

function count(n: number, item: string) {
  return n + ' ' + item + (n === 1 ? '' : 's');
}

export function GuestNotebookCopy({ account }: { account: Account }) {
  const client = useQueryClient();
  const [reviewed, setReviewed] = useState<{ destination: string; library: ReturnType<typeof reviewGuestBooks> }>();
  const library = reviewed?.destination === account.id ? reviewed.library : undefined;
  const preview = useMemo(() => library && previewGuestCopy(account.id, library), [account.id, library]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  function review() {
    try {
      setReviewed({ destination: account.id, library: reviewGuestBooks() });
      setNotice('');
    } catch {
      setNotice('No guest notebooks could be read. Open guest mode in this browser to check your library.');
    }
  }

  async function copy() {
    if (busy || !preview || preview.issue || preview.destination !== account.id) return;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch(API_BASE_URL + '/notebooks/guest-copy', {
        method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: preview.body,
      });
      if (!response.ok) {
        if (response.status === 400) {
          setNotice('This library could not be copied. Check your guest notebooks for missing text or titles.');
          return;
        }
        if (response.status === 413) {
          setNotice('The selection exceeds the 5 MiB copy limit. Your guest notebooks are unchanged.');
          return;
        }
        throw new Error();
      }
      const result = await response.json();
      if (result.destination !== account.id || !Number.isInteger(result.copied) ||
          result.copied + result.skipped !== preview.books.length) throw new Error();
      setReviewed(undefined);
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

  const books = preview?.books;
  return (
    <section aria-label="Guest notebook copy" className="space-y-3 border-t pt-4 text-sm">
      {!preview ? (
        <Button type="button" className="w-full min-h-11 whitespace-normal" variant="outline" onClick={review}>
          Review guest notebooks to copy
        </Button>
      ) : (
        <>
          <p className="break-words">Copy to <strong>{account.email || account.displayName}</strong> on this server?</p>
          <fieldset disabled={busy} className="min-w-0">
            <legend className="font-medium">Choose guest notebooks</legend>
            {library.map(({ payload, selected, issue }) => (
              <label key={payload.id} className="flex min-h-11 items-center gap-2 py-1">
                <input type="checkbox" className="size-5 shrink-0 accent-primary" disabled={!!issue} checked={selected}
                  onChange={() => {
                    setNotice('');
                    setReviewed({ ...reviewed, library: library.map(row =>
                      row.payload.id === payload.id ? { ...row, selected: !selected } : row) });
                  }} />
                <span className="min-w-0 break-words">{payload.title.trim() || 'Untitled notebook'}
                  {issue && <span className="block text-muted-foreground">{issue}</span>}
                </span>
              </label>
            ))}
          </fieldset>
          <div aria-live="polite" className="space-y-1">
            <p>{count(books.length, 'notebook')} · {count(books.reduce((n, b) => n + b.sources.length, 0), 'text source')} ·{' '}
              {count(books.reduce((n, b) => n + b.notes.length, 0), 'note')} ·{' '}
              {count(books.reduce((n, b) => n + b.messages.length, 0), 'chat message')}</p>
            <p>{preview.bytes.toLocaleString('en-US')} bytes / 5 MiB</p>
            <p>{count(preview.omitted, 'citation')} will be left out.{preview.omitted > 0 &&
              ' Only valid citations with an exact passage in a saved source can be linked.'}</p>
            {preview.issue && <p className="font-medium text-destructive">{preview.issue}</p>}
          </div>
          <p>All sources become saved text. Original files and audio are excluded. Source links and metadata stay here.
            Note titles become headings. Chats copy as text with matching citations.</p>
          <p>Available for standard accounts only. Only copy work you own. Guest originals and usage stay unchanged.
            Already copied notebooks are skipped, including later edits.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => { setReviewed(undefined); setNotice(''); }}>Cancel</Button>
            <Button type="button" disabled={busy || !!preview.issue} onClick={copy}>{busy ? 'Copying…' : 'Copy to account'}</Button>
          </div>
        </>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
