import { safeGetItem } from '@/lib/storage/storageManager';
import { get, update } from 'idb-keyval';
import { useState, useEffect, ReactNode, useCallback } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useEncryptionStore } from '@/stores/encryptionStore';
import { GuestUsage, getInitialUsage, generateGuestId, GUEST_LIMITS, normalizeGuestUsage, safeSetItem } from '@/lib/utils/contextUtils';
import { GuestContext, GuestContextType, GuestNotebookUsage } from './GuestContextInstance';

const LOCK = 'studypod:guest-usage';
const STORAGE_KEY = 'guest_mode_data';
const GUEST_ID_KEY = 'guest_id';


const ledgerKey = (id: string) => LOCK + ':' + id;

function readAllowance(raw = localStorage.getItem(STORAGE_KEY)) {
  const notebookUsage: Record<string, GuestNotebookUsage> = {};
  if (raw === null) return { usage: getInitialUsage(), notebookUsage };
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || !parsed.usage || typeof parsed.usage !== 'object' || Array.isArray(parsed.usage)
    || (parsed.notebookUsage !== undefined && (!parsed.notebookUsage || typeof parsed.notebookUsage !== 'object' || Array.isArray(parsed.notebookUsage)))) {
    throw new Error('Invalid stored guest allowance');
  }
  const entries = Object.entries(parsed.notebookUsage || {});
  if (entries.some(([id, entry]) => ['__proto__', 'constructor', 'prototype'].includes(id)
    || !entry || typeof entry !== 'object' || Array.isArray(entry))) {
    throw new Error('Invalid stored notebook allowance');
  }
  for (const [id, entry] of entries) {
    const { notebooks: _notebooks, ...counts } = normalizeGuestUsage(entry);
    notebookUsage[id] = counts;
  }
  return { usage: normalizeGuestUsage(parsed.usage), notebookUsage };
}

// A tab may exit after saving a record but before IndexedDB commits.
// Source limits measure occupied slots. A saved deletion frees one even
// when the tab exits before updating the ledger. Preserve historical usage.
function reconcileRecords(saved: ReturnType<typeof readAllowance>, owner: string, recoverMessages = false) {
  const books = JSON.parse(safeGetItem('notebooks') ?? '[]');
  const ids = new Set<string>();
  for (const book of books) {
    if (book?.user_id === owner && typeof book.id === 'string' && book.id &&
        !['__proto__', 'constructor', 'prototype'].includes(book.id)) ids.add(book.id);
  }
  if (!ids.size) return;
  saved.usage.notebooks = Math.max(saved.usage.notebooks, ids.size);
  // A portable backup has history but no device ledger. Count each saved
  // question once on hydration. A shorter history never refunds prior usage.
  if (recoverMessages) {
    const chats = JSON.parse(safeGetItem('chat_messages') ?? '[]');
    if (!Array.isArray(chats)) throw new Error('Invalid chat storage');
    const questions = new Map<string, number>();
    for (const row of chats) {
      const id = row?.notebook_id;
      if (!ids.has(id) || (row.user_id !== undefined && row.user_id !== owner)) continue;
      const prompt = typeof row.message === 'string' ? row.message
        : row.message?.type === 'human' ? row.message.content : undefined;
      if (typeof prompt === 'string' && prompt.trim()) questions.set(id, (questions.get(id) ?? 0) + 1);
    }
    for (const [id, count] of questions) {
      const entry = Object.prototype.hasOwnProperty.call(saved.notebookUsage, id) ? saved.notebookUsage[id] : { messages: 0, sources: 0 };
      saved.notebookUsage[id] = { ...entry, messages: Math.max(entry.messages, count) };
    }
    const assigned = Object.values(saved.notebookUsage).reduce((sum, entry) => sum + entry.messages, 0);
    saved.usage.messages = Math.max(saved.usage.messages, assigned);
  }
  const raw = safeGetItem('sources');
  if (raw === null) return;
  const sources = JSON.parse(raw);
  if (!Array.isArray(sources)) throw new Error('Invalid source storage');
  const counts = new Map(Array.from(ids, id => [id, 0]));
  for (const source of sources) {
    const id = source?.notebook_id;
    if (ids.has(id) && !source.metadata?.revisionPlanner) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const assigned = () => Object.values(saved.notebookUsage).reduce((sum, entry) => sum + entry.sources, 0);
  const legacy = Math.max(0, saved.usage.sources - assigned());
  for (const [id, count] of counts) {
    const entry = Object.prototype.hasOwnProperty.call(saved.notebookUsage, id) ? saved.notebookUsage[id] : { messages: 0, sources: 0 };
    saved.notebookUsage[id] = { ...entry, sources: count };
  }
  saved.usage.sources = legacy + assigned();
  return ids;
}

export const GuestProvider = ({ children }: { children: ReactNode }) => {
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { isUnlocked } = useEncryptionStore();
  const [usageAvailable, setUsageAvailable] = useState(true);
  const [isInitialized, setIsInitialized] = useState(false);
  const [guestId, setGuestId] = useState<string | null>(null);
  const [usage, setUsage] = useState<GuestUsage>(getInitialUsage());
  const [notebookUsage, setNotebookUsage] = useState<Record<string, GuestNotebookUsage>>({});
  const [authPromptOpen, setAuthPromptOpen] = useState(false);
  const [authPromptFeature, setAuthPromptFeature] = useState('');

  // Check if user is signed in via either auth system
  const isSignedIn = isAuthenticated || isUnlocked;

  // Rehydrate on sign-out. Never write a stale React snapshot back on mount.
  useEffect(() => {
    if (authLoading || isSignedIn) {
      setIsInitialized(false);
      setGuestId(null);
      return;
    }
    let revision = 0;
    const restore = async () => {
      const current = ++revision;
      try {
        if (typeof indexedDB === 'undefined' && !navigator.locks) throw new Error('No safe cross-tab storage');
        let saved = readAllowance();
        const storedId = localStorage.getItem(GUEST_ID_KEY);
        const id = storedId || generateGuestId();
        if (!storedId && !safeSetItem(GUEST_ID_KEY, id)) throw new Error('Guest identity unavailable');
        if (typeof indexedDB !== 'undefined') {
          const record = await get<string>(ledgerKey(id));
          if (current !== revision) return;
          if (record !== undefined) saved = readAllowance(record);
        }
        if (current === 1) {
          const before = JSON.stringify(saved);
          reconcileRecords(saved, id, true);
          if (before !== JSON.stringify(saved)) {
            if (typeof indexedDB !== 'undefined') {
              await update<string>(ledgerKey(id), previous => {
                saved = readAllowance(previous);
                reconcileRecords(saved, id, true);
                return JSON.stringify(saved);
              });
              if (current !== revision) return;
            }
            if (localStorage.getItem(GUEST_ID_KEY) !== id || !safeSetItem(STORAGE_KEY, JSON.stringify(saved))) {
              throw new Error('Guest storage unavailable');
            }
          }
        }
        setGuestId(id);
        setUsage(saved.usage);
        setNotebookUsage(saved.notebookUsage);
        setUsageAvailable(true);
      } catch {
        if (current === revision) setUsageAvailable(false);
      } finally {
        if (current === revision) setIsInitialized(true);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === STORAGE_KEY || event.key === GUEST_ID_KEY) restore();
    };
    window.addEventListener('storage', onStorage);
    restore();
    return () => { revision++; window.removeEventListener('storage', onStorage); };
  }, [authLoading, isSignedIn]);

  const isGuest = !isSignedIn;
  const ready = !authLoading && isGuest && isInitialized && usageAvailable;
  const remainingNotebooks = Math.max(0, GUEST_LIMITS.notebooks - usage.notebooks);
  const canCreateNotebook = isSignedIn || (ready && remainingNotebooks > 0);

  const writeUsage = useCallback(async (type: keyof GuestUsage, notebookId?: string, delta = 1, reserve = false, persist?: () => void) => {
    if (!ready || !guestId || (type !== 'notebooks' && !notebookId)) return;
    let saveFailed = false;
    try {
      if (localStorage.getItem(GUEST_ID_KEY) !== guestId) throw new Error('Guest identity changed');
      // Chrome can delay localStorage propagation even across Web Locks.
      // Commit the read and mutation in one IndexedDB transaction.
      let applied = false;
      let saved = readAllowance();
      const change = (previous?: string) => {
        if (previous !== undefined) saved = readAllowance(previous);
        if (type === 'sources' && delta < 0 && notebookId && reconcileRecords(saved, guestId)?.has(notebookId)) {
          // Another tab may already have reconciled the same deletion.
          applied = true;
          return JSON.stringify(saved);
        }
        if (persist) reconcileRecords(saved, guestId);
        const before = JSON.stringify(saved);
        if (reserve && type === 'notebooks' && saved.usage.notebooks >= GUEST_LIMITS.notebooks) {
          return JSON.stringify(saved);
        }
        if (notebookId && type !== 'notebooks') {
          if (['__proto__', 'constructor', 'prototype'].includes(notebookId)) return JSON.stringify(saved);
          const entry = Object.prototype.hasOwnProperty.call(saved.notebookUsage, notebookId)
            ? saved.notebookUsage[notebookId] : { sources: 0, messages: 0 };
          const count = entry[type] || 0;
          if (reserve && ((type === 'sources' && count >= GUEST_LIMITS.sourcesPerNotebook)
            || (type === 'messages' && count >= GUEST_LIMITS.messagesPerNotebook))) return JSON.stringify(saved);
          if (delta < 0 && !count) return JSON.stringify(saved);
          saved.notebookUsage[notebookId] = { ...entry, [type]: count + delta };
        }
        // A synchronous local save runs inside the serialized ledger update.
        // If the tab exits before saving, no reservation has committed.
        if (persist) {
          if (localStorage.getItem(GUEST_ID_KEY) !== guestId || !safeSetItem(STORAGE_KEY, before)) {
            throw new Error('Guest storage unavailable');
          }
          try { persist(); } catch (error) { saveFailed = true; throw error; }
        }
        applied = true;
        saved.usage[type] = Math.max(0, saved.usage[type] + delta);
        return JSON.stringify(saved);
      };
      if (typeof indexedDB === 'undefined') {
        if (!navigator.locks) throw new Error('No safe cross-tab storage');
        change();
      }
      else await update<string>(ledgerKey(guestId), change);
      try {
        if (localStorage.getItem(GUEST_ID_KEY) !== guestId) throw new Error('Guest identity changed');
        if (!safeSetItem(STORAGE_KEY, JSON.stringify(saved))) throw new Error('Guest storage unavailable');
      } catch (error) {
        // Undo a message reservation before sending. Local saves already ran,
        // and will be reconciled against saved records on reload.
        if (!persist && reserve && applied && typeof indexedDB !== 'undefined') {
          await update<string>(ledgerKey(guestId), previous => {
            if (previous === undefined) throw error;
            const latest = readAllowance(previous);
            if (type !== 'notebooks' && notebookId) {
              const entry = latest.notebookUsage[notebookId];
              if (!entry?.[type]) return previous;
              entry[type]--;
            }
            latest.usage[type] = Math.max(0, latest.usage[type] - 1);
            return JSON.stringify(latest);
          });
        }
        throw error;
      }
      setUsage(saved.usage);
      setNotebookUsage(saved.notebookUsage);
      return applied;
    } catch {
      if (!saveFailed) setUsageAvailable(false);
    }
  }, [ready, guestId]);

  const updateUsage = useCallback((type: keyof GuestUsage, notebookId?: string, delta = 1, reserve = false, persist?: () => void) => {
    const run = () => writeUsage(type, notebookId, delta, reserve, persist);
    if (!navigator.locks) return run();
    return navigator.locks.request(LOCK, run).catch((): undefined => { setUsageAvailable(false); return undefined; });
  }, [writeUsage]);

  const incrementUsage = useCallback((type: keyof GuestUsage, notebookId?: string) => {
    return updateUsage(type, notebookId);
  }, [updateUsage]);

  const releaseSourceSlot = useCallback((notebookId: string) => {
    if (notebookId) return updateUsage('sources', notebookId, -1);
  }, [updateUsage]);

  const getNotebookUsage = useCallback((notebookId: string) => {
    // Old saves have only global generation totals. Keep unassigned usage
    // conservatively charged until a server-backed migration can attribute it.
    const unassigned = (type: 'podcasts' | 'flashcards' | 'quizzes') =>
      Math.max(0, usage[type] - Object.values(notebookUsage).reduce((sum, entry) => sum + (entry[type] || 0), 0));
    const entry = notebookUsage[notebookId];
    return {
      sources: entry?.sources || 0,
      messages: entry?.messages || 0,
      podcasts: (entry?.podcasts || 0) + unassigned('podcasts'),
      flashcards: (entry?.flashcards || 0) + unassigned('flashcards'),
      quizzes: (entry?.quizzes || 0) + unassigned('quizzes'),
    };
  }, [notebookUsage, usage]);

  const showAuthPrompt = useCallback((feature: string) => {
    setAuthPromptFeature(feature);
    setAuthPromptOpen(true);
  }, []);

  const saveLocal = useCallback(async <T,>(type: 'notebooks' | 'sources', id: string | undefined, save: () => T) => {
    if (!isGuest) return save();
    let result: { value: T } | undefined;
    let failure: { error: unknown } | undefined;
    const reserved = await updateUsage(type, id, 1, true, () => {
      try { result = { value: save() }; }
      catch (error) { failure = { error }; throw error; }
    });
    if (failure) throw failure.error;
    // A late failure to mirror usage must never prompt a duplicate save.
    if (result) return result.value;
    if (reserved === false) {
      showAuthPrompt(type === 'sources' ? 'add more sources' : 'notebooks');
      throw new Error(type === 'sources' ? 'Guest source limit reached for this notebook.' : 'Guest notebook limit reached.');
    }
    throw new Error('Guest storage unavailable. Refresh and try again.');
  }, [isGuest, updateUsage, showAuthPrompt]);

  const createGuestSource = useCallback(<T,>(id: string, save: () => T) =>
    saveLocal('sources', id, save), [saveLocal]);

  const createGuestNotebook = useCallback(<T,>(save: () => T) =>
    saveLocal('notebooks', undefined, save), [saveLocal]);

  const sendGuestMessage = useCallback(async (id: string, send: () => Promise<unknown>) => {
    const reserved = await updateUsage('messages', id, 1, true);
    if (reserved === false) {
      showAuthPrompt('send more messages');
      throw new Error('Guest message limit reached.');
    }
    if (!reserved) throw new Error('Guest storage unavailable. Refresh and try again.');
    try {
      await send();
    } catch (error) {
      await updateUsage('messages', id, -1);
      throw error;
    }
  }, [updateUsage, showAuthPrompt]);



  const closeAuthPrompt = useCallback(() => {
    setAuthPromptOpen(false);
    setAuthPromptFeature('');
  }, []);

  const migrateToUser = async () => {
    // Do not erase notebooks' identity or reset allowances in lieu of migration.
    throw new Error('Guest migration is not available yet. Your guest data has been preserved.');
  };

  const value: GuestContextType = {
    isGuest,
    usageAvailable: ready,
    guestId,
    usage,
    canCreateNotebook,
    remainingNotebooks,
    createGuestNotebook,
    createGuestSource,
    sendGuestMessage,
    incrementUsage,
    releaseSourceSlot,
    getNotebookUsage,
    migrateToUser,
    showAuthPrompt,
    authPromptOpen,
    authPromptFeature,
    closeAuthPrompt,
  };

  return <GuestContext.Provider value={value}>{children}</GuestContext.Provider>;
};

