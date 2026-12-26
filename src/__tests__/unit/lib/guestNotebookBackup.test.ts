import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportGuestNotebooks, restoreGuestNotebooks } from '@/lib/storage/guestNotebookBackup';

const owner = 'guest_current_browser1';
const book = { id: 'one', user_id: 'guest_previous_owner', title: 'My notebook' };
const source = { id: 'source', notebook_id: book.id, type: 'text', title: 'Facts', content: '17 trays' };
const note = { id: 'note', notebook_id: book.id, title: 'Important', content: 'Remember' };
const chat = { id: 'chat', notebook_id: book.id, message: 'How many?', response: '17', citations: [{ id: source.id }] };
const backup = { notebooks: [book], sources: [source], notes: [note], chat_messages: [chat] };
const storage = new Map<string, string>();
const restore = (input: unknown, confirm = (_count: number) => true) =>
  restoreGuestNotebooks(JSON.stringify(input), confirm);

describe('portable guest notebooks', () => {
  beforeEach(() => {
    storage.clear();
    storage.set('guest_id', owner);
    storage.set('guest_mode_data', '{"usage":{"messages":12}}');
    storage.set('theme', 'dark');
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('restores messages without citations and accepts old object-shaped messages', () => {
    expect(restore({ ...backup, chat_messages: [
      { ...chat, citations: undefined, message: { type: 'human', content: 'How many?' } },
    ] })).toBe(true);
    expect(exportGuestNotebooks().chat_messages[0].message).toEqual({ type: 'human', content: 'How many?' });
  });

  it('rejects oversized backups before confirmation', () => {
    const confirm = vi.fn(() => true);
    expect(() => restoreGuestNotebooks(' '.repeat(10 * 1024 * 1024 + 1), confirm)).toThrow('10 MB');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('exports only owned notebooks and their content without exporting credentials or settings', () => {
    storage.set('notebooks', JSON.stringify([{ ...book, user_id: owner, joinCode: 'secret' },
      { ...book, id: 'other', user_id: 'account', title: 'private' }]));
    storage.set('sources', JSON.stringify([source, { ...source, id: 'other', notebook_id: 'other', content: 'private' }]));
    storage.set('notes', JSON.stringify([note]));
    storage.set('chat_messages', JSON.stringify([chat]));
    const result = exportGuestNotebooks();
    expect(JSON.stringify(result)).not.toMatch(/guest_current_browser1|secret|private|theme|usage/);
    expect(result).toMatchObject({ ...backup, notebooks: [{ ...book, user_id: 'guest' }] });
    for (const key of Object.keys(backup)) storage.delete(key);
    storage.set('guest_id', 'guest_another_browser');
    expect(restore(result)).toBe(true);
    expect(JSON.parse(storage.get('notebooks')!)).toEqual([{ ...book, user_id: 'guest_another_browser' }]);
    expect(exportGuestNotebooks()).toMatchObject({ ...result, exportedAt: expect.any(String) });
  });

  it('accepts old JSON-string downloads with absent collections and leaves existing allowances alone', () => {
    const confirm = vi.fn(() => true);
    const before = new Map(storage);
    expect(restore({ notebooks: JSON.stringify([book]), sources: JSON.stringify([source]), notes: null, chat_messages: null }, confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledWith(1);
    for (const [key, value] of before) expect(storage.get(key)).toBe(value);
    expect(JSON.parse(storage.get('sources')!)).toEqual([source]);
    expect(storage.get('notes')).toBe('[]');
  });

  it.each([
    { notebooks: [] }, { notebooks: [{ ...book, user_id: 'account' }] },
    { notebooks: [book, { ...book, id: 'two', user_id: owner }] }, { notebooks: [book, book] },
    { notebooks: Array.from({ length: 4 }, (_, i) => ({ ...book, id: 'n' + i })) },
    { sources: [{ ...source, notebook_id: 'other' }] }, { sources: [source, source] },
    { sources: [{ ...source, url: 'javascript:alert(1)' }] },
    { notes: [{ ...note, content: 42 }] }, { notes: [{ ...note, user_id: owner }] },
    { notes: [{ ...note, id: 'constructor' }] }, { chat_messages: 'not JSON' }, { chat_messages: undefined },
  ])('rejects malformed or ambiguous records before confirmation (%#)', changes => {
    const confirm = vi.fn(() => true);
    const before = new Map(storage);
    expect(() => restore({ ...backup, ...changes }, confirm)).toThrow();
    expect(confirm).not.toHaveBeenCalled();
    expect(storage).toEqual(before);
  });

  it.each(Object.keys(backup))('never overwrites existing %s', key => {
    storage.set(key, '[{"id":"existing"}]');
    const before = new Map(storage);
    expect(() => restore(backup)).toThrow('empty');
    expect(storage).toEqual(before);
  });

  it('honours cancellation and detects changes while waiting for confirmation', () => {
    const before = new Map(storage);
    expect(restore(backup, () => false)).toBe(false);
    expect(storage).toEqual(before);
    expect(() => restore(backup, () => { storage.set('notes', 'new'); return true; })).toThrow('changed');
    expect(storage.get('notes')).toBe('new');
    expect(storage.has('notebooks')).toBe(false);
  });

  it('rolls back a storage failure including the exact previous empty value', () => {
    storage.set('notes', '[ ]');
    const before = new Map(storage);
    const set = localStorage.setItem;
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'notebooks') throw new Error('Quota');
      set(key, value);
    });
    expect(() => restore(backup)).toThrow('storage');
    expect(storage).toEqual(before);
  });
});
