import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORAGE_CONSTANTS, compressString, decompressString, formatBytes, getItemSize,
  getStorageStats, getStorageUsage, safeGetItem, safeSetItem, validateStorageSize,
} from '@/lib/storage/storageManager';
import { localStorageService } from '@/services/localStorageService';

const queueSync = vi.hoisted(() => vi.fn());
vi.mock('@/services/encryptionService', () => ({ encryptionService: {} }));
vi.mock('@/lib/sync/syncManager', () => ({ getSyncManager: () => ({ queueSync }) }));

const entries = new Map<string, string>();
const setItem = vi.fn((key: string, value: string) => { entries.set(key, value); });
const maxBytes = STORAGE_CONSTANTS.MAX_STORAGE_BYTES;

function fillTo(bytes: number) {
  entries.set('pad', 'x'.repeat((bytes - getStorageUsage()) / 2 - 'pad'.length));
  expect(getStorageUsage()).toBe(bytes);
}

beforeEach(() => {
  entries.clear();
  vi.clearAllMocks();
  queueSync.mockResolvedValue(undefined);
  vi.stubGlobal('localStorage', {
    get length() { return entries.size; },
    key: (i: number) => [...entries.keys()][i] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem,
    removeItem: (key: string) => entries.delete(key),
    clear: () => entries.clear(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('local storage limits', () => {
  it('counts the key exactly once, including empty keys and empty values', () => {
    entries.set('', 'q');
    entries.set('empty', '');
    expect(getItemSize('empty')).toBe(10);
    expect(getStorageStats()).toMatchObject({ totalBytes: 12, itemCount: 2 });
    fillTo(maxBytes - 8);
    expect(validateStorageSize('new', 'xx').valid).toBe(false);
    expect(validateStorageSize('new', 'x').valid).toBe(true);
    expect(validateStorageSize('empty', '12345').valid).toBe(false);
    expect(safeSetItem('empty', '1234').success).toBe(true);
    expect(getStorageUsage()).toBe(maxBytes);
    expect(validateStorageSize('empty', '12345').valid).toBe(false);
  });

  it('allows non-growing edits above the soft limit while blocking even one extra character', () => {
    entries.set('target', 'original');
    fillTo(maxBytes + 1000);
    expect(safeSetItem('target', 'equalLen').success).toBe(true);
    expect(safeSetItem('target', 'tiny').success).toBe(true);
    const rejected = safeSetItem('target', 'tiny!');
    expect(rejected.success).toBe(false);
    expect(rejected.error).toContain('Available: 8 Bytes');
    expect(safeSetItem('other', 'x').error).toContain('Available: 0 Bytes');
    expect(safeGetItem('target')).toBe('tiny');
    expect(getStorageStats().availableBytes).toBe(0);
    for (const invalid of [-1, NaN, Infinity]) expect(formatBytes(invalid)).toBe('0 Bytes');
  });

  it('never frees space by discarding chats, unlinked content or saved audio metadata', () => {
    entries.set('notebooks', JSON.stringify([{ id: 'n', title: 'Before' }]));
    entries.set('sources', JSON.stringify([{ id: 's', notebook_id: 'other' }]));
    entries.set('notes', JSON.stringify([{ id: 'm', notebook_id: 'other' }]));
    entries.set('podcasts', JSON.stringify([{ id: 'p', notebook_id: 'n' }]));
    entries.set('chat_messages', JSON.stringify(Array.from({ length: 8 }, (_, id) => ({
      id, notebook_id: 'n', created_at: '2001-01-01T00:00:00.000Z',
    }))));
    fillTo(maxBytes);
    const before = new Map(entries);
    expect(() => localStorageService.updateNotebook('n', { title: 'A longer title' }))
      .toThrow('Storage limit exceeded');
    // Even previously deployed call sites cannot opt into eviction on failure.
    const legacyOptions = { compress: true, forceCleanup: true };
    expect(safeSetItem('extra', 'growing', legacyOptions).success).toBe(false);
    expect(entries).toEqual(before);
    expect(setItem).not.toHaveBeenCalled();
    expect(queueSync).not.toHaveBeenCalled();
  });

  it('stops on a browser quota failure without retrying, syncing or cascading a deletion', () => {
    entries.set('notebooks', JSON.stringify([{ id: 'n', title: 'Before' }]));
    entries.set('sources', JSON.stringify([{ id: 's', notebook_id: 'n' }]));
    const before = new Map(entries);
    setItem.mockImplementationOnce(() => { throw new DOMException('Quota full', 'QuotaExceededError'); });
    expect(() => localStorageService.deleteNotebook('n')).toThrow('Browser storage is full');
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(entries).toEqual(before);
    expect(queueSync).not.toHaveBeenCalled();
  });

  it('saves long multilingual content exactly, including when compression fails', () => {
    const content = JSON.stringify([{ text: 'Plato — Πολιτεία 📙 共和國 '.repeat(150) }]);
    expect(decompressString(compressString(content))).toBe(content);
    expect(safeSetItem('notes', content).success).toBe(true);
    expect(safeGetItem('notes')).toBe(content);
    vi.stubGlobal('btoa', () => { throw new Error('Encoding unavailable'); });
    expect(safeSetItem('notes', content)).toEqual({ success: true, compressed: false });
    expect(safeGetItem('notes')).toBe(content);
  });

  it('declines a lossy encoding, reads legacy records and keeps them intact on failure', () => {
    const previous = JSON.stringify([{ id: 'older' }]);
    entries.set('notes', 'LZ:' + btoa(previous));
    expect(safeGetItem('notes')).toBe(previous);
    const content = 'long text '.repeat(200);
    vi.stubGlobal('btoa', () => 'YQ==');
    expect(compressString(content)).toBe(content);
    fillTo(maxBytes);
    expect(safeSetItem('notes', content).success).toBe(false);
    expect(safeGetItem('notes')).toBe(previous);
    expect(setItem).not.toHaveBeenCalled();
  });
});
