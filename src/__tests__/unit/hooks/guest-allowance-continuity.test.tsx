import { ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestProvider } from '@/contexts/GuestContext';
import { restoreGuestNotebooks } from '@/lib/storage/guestNotebookBackup';
import { useGuest, useNotebookLimits } from '@/hooks/useGuest';
import { getInitialUsage } from '@/lib/utils/contextUtils';

const auth = vi.hoisted(() => ({ isAuthenticated: false, loading: false }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('@/stores/encryptionStore', () => ({ useEncryptionStore: () => ({ isUnlocked: false }) }));
const wrapper = ({ children }: { children: ReactNode }) => <GuestProvider>{children}</GuestProvider>;
const mount = () => renderHook(() => ({ guest: useGuest(), a: useNotebookLimits('a'), b: useNotebookLimits('b') }), { wrapper });

describe('guest allowance continuity', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, run: () => Promise<unknown>) => run() } }); localStorage.clear(); auth.isAuthenticated = false; auth.loading = false; });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('preserves usage and refuses saves without either cross-tab mechanism', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('indexedDB', undefined);
    const saved = JSON.stringify({ usage: { notebooks: 2 } });
    localStorage.setItem('guest_mode_data', saved);
    const hook = mount();
    const save = vi.fn();
    expect(hook.result.current.guest.usageAvailable).toBe(false);
    await expect(hook.result.current.guest.createGuestNotebook(save)).rejects.toThrow('storage unavailable');
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem('guest_mode_data')).toBe(saved);
  });

  it('counts generation per notebook and preserves it after reload and source deletion', () => {
    const first = mount();
    act(() => {
      first.result.current.guest.incrementUsage('podcasts', 'a');
      first.result.current.guest.incrementUsage('quizzes', 'a');
      first.result.current.guest.incrementUsage('quizzes', 'a');
      for (let i = 0; i < 10; i++) first.result.current.guest.incrementUsage('flashcards', 'a');
      first.result.current.guest.incrementUsage('sources', 'a');
    });
    expect(first.result.current.guest.getNotebookUsage('a').sources).toBe(1);
    act(() => {
      first.result.current.guest.releaseSourceSlot('a');
    });
    expect(first.result.current.guest.getNotebookUsage('a').sources).toBe(0);
    expect(first.result.current.a.canGeneratePodcast).toBe(false);
    expect(first.result.current.a.canCreateQuiz).toBe(false);
    expect(first.result.current.a.canCreateFlashcards).toBe(false);
    expect(first.result.current.b.canGeneratePodcast).toBe(true);
    expect(first.result.current.b.canCreateQuiz).toBe(true);
    expect(first.result.current.b.canCreateFlashcards).toBe(true);
    first.unmount();
    const second = mount();
    expect(second.result.current.a.canGeneratePodcast).toBe(false);
    expect(second.result.current.b.canGeneratePodcast).toBe(true);
  });

  it('restores the existing guest identity and allowance after signing out from a signed-in mount', () => {
    localStorage.setItem('guest_id', 'original-guest');
    localStorage.setItem('guest_mode_data', JSON.stringify({ usage: { ...getInitialUsage(), notebooks: 3 }, notebookUsage: {} }));
    auth.isAuthenticated = true;
    const hook = mount();
    expect(hook.result.current.guest.isGuest).toBe(false);
    auth.isAuthenticated = false;
    hook.rerender();
    expect(hook.result.current.guest.guestId).toBe('original-guest');
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
    auth.isAuthenticated = true;
    hook.rerender();
    auth.isAuthenticated = false;
    hook.rerender();
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
  });

  it('retains unassigned legacy generation usage rather than granting a fresh allowance', () => {
    localStorage.setItem('guest_mode_data', JSON.stringify({ usage: { ...getInitialUsage(), podcasts: 1 }, notebookUsage: {} }));
    const hook = mount();
    expect(hook.result.current.a.canGeneratePodcast).toBe(false);
    expect(hook.result.current.b.canGeneratePodcast).toBe(false);
  });

  it('does not silently delete guest identity and usage when migration is unavailable', async () => {
    const hook = mount();
    act(() => { hook.result.current.guest.incrementUsage('notebooks'); });
    const saved = localStorage.getItem('guest_mode_data');
    const id = hook.result.current.guest.guestId;
    await expect(hook.result.current.guest.migrateToUser()).rejects.toThrow('preserved');
    expect(localStorage.getItem('guest_mode_data')).toBe(saved);
    expect(localStorage.getItem('guest_id')).toBe(id);
  });
  it('normalizes partial records and rejects negative, string, and fractional counters', () => {
    localStorage.setItem('guest_mode_data', JSON.stringify({
      usage: { notebooks: -1, podcasts: 1 },
      notebookUsage: { a: { sources: '5', messages: 0.5, podcasts: 1 }, b: {} },
    }));
    const hook = mount();
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
    expect(hook.result.current.a.sourcesRemaining).toBe(0);
    expect(hook.result.current.a.messagesRemaining).toBe(0);
    act(() => { hook.result.current.guest.incrementUsage('quizzes', 'b'); });
    expect(hook.result.current.guest.usage.quizzes).toBe(1);
    expect(hook.result.current.b.canCreateQuiz).toBe(true);
  });

  it.each(['{broken', 'null', '[]', '{"usage":[]}'])('preserves corrupt storage and closes limits: %s', (saved) => {
    localStorage.setItem('guest_mode_data', saved);
    const hook = mount();
    expect(hook.result.current.guest.usageAvailable).toBe(false);
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
    expect(hook.result.current.a.canAddSource).toBe(false);
    expect(hook.result.current.a.canGeneratePodcast).toBe(false);
    expect(localStorage.getItem('guest_mode_data')).toBe(saved);
  });

  it('requires a notebook for guest checks and always returns callable checks', () => {
    const hook = renderHook(() => useNotebookLimits(undefined), { wrapper });
    expect(hook.result.current.checkSourceLimit()).toBe(false);
    expect(hook.result.current.checkMessageLimit()).toBe(false);
    auth.isAuthenticated = true;
    hook.rerender();
    expect(hook.result.current.checkSourceLimit()).toBe(true);
    expect(hook.result.current.checkMessageLimit()).toBe(true);
  });

  it.each([null, 'invalid', [], 12])('preserves malformed notebook entry without resetting usage: %j', (entry) => {
    const saved = JSON.stringify({ usage: getInitialUsage(), notebookUsage: { a: entry } });
    localStorage.setItem('guest_mode_data', saved);
    const hook = mount();
    expect(hook.result.current.guest.usageAvailable).toBe(false);
    expect(hook.result.current.a.canAddSource).toBe(false);
    expect(hook.result.current.a.canGeneratePodcast).toBe(false);
    expect(localStorage.getItem('guest_mode_data')).toBe(saved);
  });

  it('blocks mutations until authentication and allowance initialization finish', () => {
    auth.loading = true;
    const hook = mount();
    expect(hook.result.current.a.canAddSource).toBe(false);
    act(() => { hook.result.current.guest.incrementUsage('notebooks'); });
    expect(hook.result.current.guest.usage.notebooks).toBe(0);
    expect(localStorage.getItem('guest_mode_data')).toBeNull();
    auth.loading = false;
    hook.rerender();
    act(() => { hook.result.current.guest.incrementUsage('notebooks'); });
    expect(hook.result.current.guest.usage.notebooks).toBe(1);
  });

  it('keeps guest checks closed without crashing when secure identity generation fails', () => {
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => { throw new Error('Unavailable'); });
    const hook = mount();
    expect(hook.result.current.guest.isGuest).toBe(true);
    expect(hook.result.current.guest.guestId).toBeNull();
    expect(hook.result.current.guest.usageAvailable).toBe(false);
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
    expect(hook.result.current.a.canGeneratePodcast).toBe(false);
    expect(localStorage.getItem('guest_mode_data')).toBeNull();
  });

  it('reloads usage changed during a signed-in session without writing it back', () => {
    const first = mount();
    act(() => { first.result.current.guest.incrementUsage('notebooks'); });
    auth.isAuthenticated = true;
    first.rerender();
    const latest = JSON.stringify({ usage: { notebooks: 3 }, notebookUsage: {} });
    localStorage.setItem('guest_mode_data', latest);
    auth.isAuthenticated = false;
    first.rerender();
    expect(first.result.current.guest.canCreateNotebook).toBe(false);
    expect(localStorage.getItem('guest_mode_data')).toBe(latest);
  });

  it('merges sequential writes before storage events and refreshes a stale tab', () => {
    const first = mount();
    const second = mount();
    act(() => {
      first.result.current.guest.incrementUsage('podcasts', 'a');
      second.result.current.guest.incrementUsage('sources', 'b');
      second.result.current.guest.releaseSourceSlot('a');
    });
    expect(second.result.current.a.canGeneratePodcast).toBe(false);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'guest_mode_data' })); });
    expect(first.result.current.guest.usage.sources).toBe(1);
    expect(first.result.current.guest.getNotebookUsage('b').sources).toBe(1);
  });

  it('blocks writes when storage becomes corrupt after mount', () => {
    const hook = mount();
    localStorage.setItem('guest_mode_data', '');
    act(() => { hook.result.current.guest.incrementUsage('notebooks'); });
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
    expect(localStorage.getItem('guest_mode_data')).toBe('');
  });

  it('closes guest gates on a failed write', () => {
    const hook = mount();
    vi.stubGlobal('localStorage', { getItem: localStorage.getItem.bind(localStorage), setItem() { throw new Error('Full'); } });
    act(() => { hook.result.current.guest.incrementUsage('notebooks'); });
    expect(hook.result.current.guest.usageAvailable).toBe(false);
    expect(hook.result.current.guest.canCreateNotebook).toBe(false);
  });

  it('never creates a notebook if reserving the slot fails', async () => {
    const hook = mount();
    const save = vi.fn();
    vi.stubGlobal('localStorage', { getItem: localStorage.getItem.bind(localStorage), setItem() { throw new Error('Full'); } });
    await act(async () => {
      await expect(hook.result.current.guest.createGuestNotebook(save)).rejects.toThrow('storage unavailable');
    });
    expect(save).not.toHaveBeenCalled();
    expect(hook.result.current.guest.usageAvailable).toBe(false);
  });

  it('serializes two tabs competing for the final notebook and charges only successful saves', async () => {
    let queue = Promise.resolve<unknown>(undefined);
    const request = vi.fn((_name: string, run: () => Promise<unknown>) => {
      const next = queue.then(run);
      queue = next.catch(() => undefined);
      return next;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    localStorage.setItem('guest_mode_data', JSON.stringify({ usage: { notebooks: 2 } }));
    const first = mount();
    const second = mount();
    const save = vi.fn().mockReturnValue('created');
    await act(async () => {
      await expect(first.result.current.guest.createGuestNotebook(() => { throw new Error('Full'); })).rejects.toThrow('Full');
      const results = await Promise.allSettled([
        first.result.current.guest.createGuestNotebook(save),
        second.result.current.guest.createGuestNotebook(save),
      ]);
      expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(first.result.current.guest.canCreateNotebook).toBe(false);
    expect(second.result.current.guest.canCreateNotebook).toBe(false);
    expect(new Set(request.mock.calls.map(call => call[0])).size).toBe(1);
  });

  it('never persists a charge before the local record exists', async () => {
    const hook = mount();
    await act(async () => {
      const counts = () => JSON.parse(localStorage.getItem('guest_mode_data')!).usage;
      await hook.result.current.guest.createGuestNotebook(() => expect(counts().notebooks).toBe(0));
      await hook.result.current.guest.createGuestSource('a', () => expect(counts().sources).toBe(0));
      expect(counts()).toMatchObject({ notebooks: 1, sources: 1 });
    });
  });

  it('restores question usage on a fresh device and charges the next message only once', async () => {
    localStorage.setItem('guest_id', 'guest_fresh_browser');
    const chat = { id: 'q1', notebook_id: 'a', message: 'How many trays?', response: '17 trays.' };
    expect(restoreGuestNotebooks(JSON.stringify({
      format: 'studypod-guest-v1', notebooks: [{ id: 'a', user_id: 'guest', title: 'Cedar' }],
      sources: [], notes: [], chat_messages: [chat],
    }), () => true)).toBe(true);
    const restored = mount();
    expect(restored.result.current.a.messagesRemaining).toBe(19);
    expect(restored.result.current.guest.usage.messages).toBe(1);
    await act(async () => {
      await restored.result.current.guest.sendGuestMessage('a', async () => {
        localStorage.setItem('chat_messages', JSON.stringify([chat, { ...chat, id: 'q2' }]));
      });
    });
    restored.unmount();
    const reopened = mount();
    expect(reopened.result.current.a.messagesRemaining).toBe(18);
    expect(reopened.result.current.guest.usage.messages).toBe(2);
  });

  it('counts only owned questions on sign-out and keeps higher historical use', () => {
    const saved = JSON.stringify({ usage: { messages: 7 }, notebookUsage: { a: { messages: 7 } } });
    localStorage.setItem('guest_mode_data', saved);
    localStorage.setItem('guest_id', 'owner');
    localStorage.setItem('notebooks', JSON.stringify([
      { id: 'a', user_id: 'owner' }, { id: 'b', user_id: 'owner' }, { id: 'c', user_id: 'other' },
    ]));
    localStorage.setItem('chat_messages', JSON.stringify([
      { notebook_id: 'a', message: 'Only surviving question' },
      { notebook_id: 'b', message: { type: 'human', content: 'Question' } },
      { notebook_id: 'b', message: { type: 'ai', content: 'Reply' } },
      { notebook_id: 'b', message: 'Foreign question', user_id: 'other' },
      { notebook_id: 'c', message: 'Another guest' },
    ]));
    auth.isAuthenticated = true;
    const hook = mount();
    expect(localStorage.getItem('guest_mode_data')).toBe(saved);
    auth.isAuthenticated = false;
    hook.rerender();
    expect(hook.result.current.a.messagesUsed).toBe(7);
    expect(hook.result.current.b.messagesUsed).toBe(1);
    expect(hook.result.current.guest.usage.messages).toBe(8);
  });

  it('restores deleted slots exactly once even if the release arrives after recovery', async () => {
    localStorage.setItem('guest_id', 'owner');
    localStorage.setItem('notebooks', JSON.stringify([{id:'a',user_id:'owner'}]));
    localStorage.setItem('sources', JSON.stringify([{notebook_id:'a'}]));
    localStorage.setItem('guest_mode_data', JSON.stringify({
      usage:{messages:7, sources:4}, notebookUsage:{a:{sources:2,messages:7}},
    }));
    const hook = mount();
    expect(hook.result.current.a.sourcesUsed).toBe(1);
    await act(async () => { await hook.result.current.guest.releaseSourceSlot('a'); });
    expect(hook.result.current.a.sourcesUsed).toBe(1);
    expect(hook.result.current.guest.usage).toMatchObject({messages:7,sources:3});
    hook.unmount();
    localStorage.setItem('sources', '[]');
    const reopened = mount();
    expect(reopened.result.current.a.sourcesUsed).toBe(0);
    expect(reopened.result.current.guest.usage).toMatchObject({messages:7,sources:2});
  });

  it('recovers committed records after a ledger interruption without charging other guests or seeded guides', () => {
    localStorage.setItem('guest_id', 'owner');
    localStorage.setItem('notebooks', JSON.stringify([{id:'a',user_id:'owner'}, {id:'b',user_id:'other'}]));
    localStorage.setItem('sources', JSON.stringify([{notebook_id:'a'}, {notebook_id:'b'},
      {notebook_id:'a',metadata:{revisionPlanner:true}}]));
    localStorage.setItem('guest_mode_data', JSON.stringify({usage:{messages:7}}));
    for (let i = 0; i < 2; i++) {
      const hook = mount();
      expect(hook.result.current.guest.usage).toMatchObject({ notebooks: 1, sources: 1, messages: 7 });
      expect(hook.result.current.a.sourcesUsed).toBe(1);
      expect(hook.result.current.b.sourcesUsed).toBe(0);
      hook.unmount();
    }
  });

  it('rejects unassigned usage for notebook features', () => {
    const hook = mount();
    act(() => {
      hook.result.current.guest.incrementUsage('messages');
      hook.result.current.guest.incrementUsage('sources');
    });
    expect(hook.result.current.guest.usage).toEqual(getInitialUsage());
  });

  it('reserves before saving sources and refunds a failed save only in its notebook', async () => {
    const hook = mount();
    const save = vi.fn(() => true);
    await act(async () => {
      const create = hook.result.current.guest.createGuestSource;
      for (let i = 0; i < 4; i++) await create('a', save);
      await expect(create('a', () => { throw new Error('full'); })).rejects.toThrow('full');
      const results = await Promise.allSettled(['a', 'a', 'b'].map(id => create(id, save)));
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    });
    expect(save).toHaveBeenCalledTimes(6);
    expect(hook.result.current.a.sourcesRemaining).toBe(0);
    expect(hook.result.current.b.sourcesRemaining).toBe(4);
  });

  it('reserves the last message before sending and refunds a failed send', async () => {
    const hook = mount();
    const send = vi.fn(async () => undefined);
    await act(async () => {
      for (let i = 0; i < 19; i++) await hook.result.current.guest.sendGuestMessage('a', send);
      await expect(hook.result.current.guest.sendGuestMessage('a', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
      const race = await Promise.allSettled(['a', 'a', 'b'].map(id => hook.result.current.guest.sendGuestMessage(id, send)));
      expect(race.filter(r => r.status === 'rejected')).toHaveLength(1);
    });
    expect(send).toHaveBeenCalledTimes(21);
    expect(hook.result.current.a.canSendMessage).toBe(false);
    expect(hook.result.current.b.canSendMessage).toBe(true);
  });
});
