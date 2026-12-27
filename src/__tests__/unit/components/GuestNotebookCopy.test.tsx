import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { GuestNotebookCopy } from '@/components/profile/GuestNotebookCopy';

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it('requires review and confirmation, submits only the reviewed text and preserves the guest allowance', async () => {
  const owner = 'guest_current_browser1';
  const child = { notebook_id: 'one' };
  localStorage.setItem('guest_id', owner);
  localStorage.setItem('guest_mode_data', '{"usage":{"messages":1}}');
  localStorage.setItem('notebooks', JSON.stringify([
    { id: 'one', user_id: owner, title: 'Cedar' },
    { id: 'two', user_id: 'guest_other_browser2', title: 'Unrelated' },
  ]));
  localStorage.setItem('sources', JSON.stringify([{ ...child, id: 'a', title: 'Text', content: 'Blue trays',
    type: 'text', metadata: { private: 'excluded' } }]));
  localStorage.setItem('notes', JSON.stringify([{ ...child, id: 'b', title: 'Saved', content: 'Memo' }]));
  localStorage.setItem('chat_messages', JSON.stringify([{ ...child, id: 'c', message: 'What?', response: 'Blue [1]',
    citations: { citations: [{ citation_id: 1, source_id: 'a', excerpt: 'Blue trays', extra: 'excluded' }] } }]));
  const original = JSON.stringify(localStorage);
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ destination: 'signed', copied: 1, skipped: 0 }) });
  vi.stubGlobal('fetch', request);
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>
    <GuestNotebookCopy account={{ id: 'signed', displayName: 'Test', email: 'test@example.invalid' }} />
  </QueryClientProvider>);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  expect(screen.queryByText('Cedar')).toBeNull();
  click('Review guest notebooks to copy');
  expect(screen.getByText('test@example.invalid')).toBeVisible();
  expect(screen.getByText('Cedar')).toBeVisible();
  expect(screen.getByText(/1 notebook.*1 text source.*1 note.*2 chat messages/)).toBeVisible();
  click('Cancel');
  expect(screen.queryByText('Cedar')).toBeNull();
  click('Review guest notebooks to copy');
  expect(request).not.toHaveBeenCalled();
  click('Copy to account');
  expect(await screen.findByText(/Copied 1 notebook/)).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url).toMatch(/\/notebooks\/guest-copy$/);
  expect(options.credentials).toBe('include');
  expect(options.body).not.toMatch(/guest_current_browser1|excluded|Unrelated/);
  const payload = JSON.parse(options.body);
  expect(payload.destination).toBe('signed');
  expect(payload.books[0].messages[1].references[0]).toMatchObject({ id: 1, source: 'a', excerpt: 'Blue trays' });
  expect(JSON.stringify(localStorage)).toBe(original);
});

const owner = 'guest_current_browser1';
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const submit = () => screen.getByRole('button', { name: 'Copy to account' });
function review(titles = ['Cedar']) {
  localStorage.setItem('guest_id', owner);
  localStorage.setItem('notebooks', JSON.stringify(titles.map((title, index) =>
    ({ id: 'book' + index, user_id: owner, title }))));
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ destination: 'signed', copied: 1, skipped: 0 }) });
  vi.stubGlobal('fetch', request);
  const client = new QueryClient();
  const view = (id: string) => <QueryClientProvider client={client}>
    <GuestNotebookCopy account={{ id, displayName: id }} />
  </QueryClientProvider>;
  const { rerender } = render(view('signed'));
  click('Review guest notebooks to copy');
  return { request, switchAccount: () => rerender(view('other')) };
}

it('counts lost citations and only sends the exact passage in this notebook, even with a stale line hint', async () => {
  const source = { notebook_id: 'book0', id: 'a', title: 'Text', type: 'pdf', content: 'A\nBlue trays' };
  localStorage.setItem('sources', JSON.stringify([source, { ...source, notebook_id: 'book1', id: 'b' }]));
  const match = { citation_id: 1, source_id: 'a', excerpt: 'Blue trays', chunk_lines_from: 1000 };
  const message = { notebook_id: 'book0', message: 'What?', response: 'Blue' };
  const rows = [match, null, { ...match, citation_id: -1 }, { ...match, source_id: 'b' },
    { ...match, excerpt: 'blue trays' }, { ...match, excerpt: ' ' }, { ...match, excerpt: undefined },
    { ...match, source_id: undefined }, { ...match, source_id: 'missing' }];
  localStorage.setItem('chat_messages', JSON.stringify([
    { ...message, id: 'c', citations: { citations: rows } },
    { ...message, id: 'd', response: '', citations: { citations: [match] } },
  ]));
  const { request } = review(['Cedar', 'Oak']);
  expect(screen.getByText(/9 citations will be left out/)).toBeVisible();
  expect(screen.getByText(/All sources become saved text/)).toBeVisible();
  const toggle = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }));
  toggle('Cedar');
  expect(screen.getByText(/0 citations will be left out/)).toBeVisible();
  toggle('Oak');
  expect(submit()).toBeDisabled();
  toggle('Cedar');
  expect(screen.getByText(/9 citations will be left out/)).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  localStorage.setItem('sources', '[]');
  fireEvent.click(submit());
  expect(await screen.findByText(/Copied 1 notebook/)).toBeVisible();
  const { books } = JSON.parse(request.mock.calls[0][1].body);
  expect(books).toHaveLength(1);
  expect(books[0].sources).toEqual([{ id: 'a', title: 'Text', content: source.content }]);
  expect(books[0].messages[1].references).toEqual([{ id: 1, source: 'a', excerpt: 'Blue trays', from: 2 }]);
});

it('leaves a notebook without saved text out and locks selection during submission', async () => {
  localStorage.setItem('sources', JSON.stringify([
    { id: 'a', notebook_id: 'book0', title: 'Scan', type: 'image', content: null },
  ]));
  const { request } = review(['Scan book', 'Cedar', ' ']);
  expect(screen.getByRole('checkbox', { name: /Scan book/ })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: /Untitled notebook/ })).toBeDisabled();
  expect(screen.getByText(/no saved text/)).toBeVisible();
  const valid = screen.getByRole('checkbox', { name: 'Cedar' });
  expect(valid).toBeChecked();
  fireEvent.click(submit());
  expect(valid).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(await screen.findByText(/Copied 1 notebook/)).toBeVisible();
  const { books } = JSON.parse(request.mock.calls[0][1].body);
  expect(books.map((book: { id: string }) => book.id)).toEqual(['book1']);
});

it('measures the exact UTF-8 JSON body and prevents sending even one extra byte', async () => {
  const source = { id: 'a', title: 'Text', content: '' };
  const book = { id: 'book0', title: 'Cedar', sources: [source], notes: [], messages: [] };
  const limit = 5 * 1024 * 1024;
  const room = limit - JSON.stringify({ destination: 'signed', books: [book] }).length;
  const exact = 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
  const setContent = (content: string) => localStorage.setItem('sources',
    JSON.stringify([{ ...source, notebook_id: 'book0', type: 'text', content }]));
  setContent(exact + 'x');
  const { request } = review();
  expect(screen.getByText('5,242,881 bytes / 5 MiB')).toBeVisible();
  expect(submit()).toBeDisabled();
  fireEvent.click(submit());
  expect(request).not.toHaveBeenCalled();
  click('Cancel');
  setContent(exact);
  click('Review guest notebooks to copy');
  expect(screen.getByText('5,242,880 bytes / 5 MiB')).toBeVisible();
  fireEvent.click(submit());
  expect(await screen.findByText(/Copied 1 notebook/)).toBeVisible();
  expect(new Blob([request.mock.calls[0][1].body]).size).toBe(limit);
});

it('requires another review when the destination changes', () => {
  const { request, switchAccount } = review();
  expect(submit()).toBeEnabled();
  switchAccount();
  expect(screen.queryByRole('button', { name: 'Copy to account' })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
