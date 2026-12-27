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
