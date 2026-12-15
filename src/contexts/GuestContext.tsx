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
        let saved = readAllowance();
        const storedId = localStorage.getItem(GUEST_ID_KEY);
        const id = storedId || generateGuestId();
        if (!storedId && !safeSetItem(GUEST_ID_KEY, id)) throw new Error('Guest identity unavailable');
        if (typeof indexedDB !== 'undefined') {
          const record = await get<string>(ledgerKey(id));
          if (current !== revision) return;
          if (record !== undefined) saved = readAllowance(record);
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

  const writeUsage = useCallback(async (type: keyof GuestUsage, notebookId?: string, delta = 1, reserve = false) => {
    if (!ready || !guestId || (type !== 'notebooks' && !notebookId)) return;
    try {
      if (localStorage.getItem(GUEST_ID_KEY) !== guestId) throw new Error('Guest identity changed');
      // Chrome can delay localStorage propagation even across Web Locks.
      // Commit the read and mutation in one IndexedDB transaction.
      let applied = false;
      let saved = readAllowance();
      const change = (previous?: string) => {
        if (previous !== undefined) saved = readAllowance(previous);
        if (reserve && type === 'notebooks' && saved.usage.notebooks >= GUEST_LIMITS.notebooks) {
          return JSON.stringify(saved);
        }
        if (notebookId && type !== 'notebooks') {
          if (['__proto__', 'constructor', 'prototype'].includes(notebookId)) return JSON.stringify(saved);
          const entry = Object.prototype.hasOwnProperty.call(saved.notebookUsage, notebookId)
            ? saved.notebookUsage[notebookId] : { sources: 0, messages: 0 };
          const count = entry[type] || 0;
          if (reserve && count >= (type === 'sources' ? GUEST_LIMITS.sourcesPerNotebook : GUEST_LIMITS.messagesPerNotebook)) return JSON.stringify(saved);
          if (delta < 0 && !count) return JSON.stringify(saved);
          saved.notebookUsage[notebookId] = { ...entry, [type]: count + delta };
        }
        applied = true;
        saved.usage[type] = Math.max(0, saved.usage[type] + delta);
        return JSON.stringify(saved);
      };
      if (typeof indexedDB === 'undefined') change();
      else await update<string>(ledgerKey(guestId), change);
      try {
        if (localStorage.getItem(GUEST_ID_KEY) !== guestId) throw new Error('Guest identity changed');
        if (!safeSetItem(STORAGE_KEY, JSON.stringify(saved))) throw new Error('Guest storage unavailable');
      } catch (error) {
        // No action started yet. Undo only our reservation on the latest ledger,
        // preserving any other tab's intervening updates.
        if (reserve && applied && typeof indexedDB !== 'undefined') {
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
      setUsageAvailable(false);
    }
  }, [ready, guestId]);

  const updateUsage = useCallback((type: keyof GuestUsage, notebookId?: string, delta = 1, reserve = false) => {
    const run = () => writeUsage(type, notebookId, delta, reserve);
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

  const createGuestSource = useCallback(async <T,>(id: string, save: () => T) => {
    if (!isGuest) return save();
    const reserved = await updateUsage('sources', id, 1, true);
    if (reserved === false) {
      showAuthPrompt('add more sources');
      throw new Error('Guest source limit reached for this notebook.');
    }
    if (!reserved) throw new Error('Guest storage unavailable. Refresh and try again.');
    try {
      return await save();
    } catch (error) {
      await updateUsage('sources', id, -1);
      throw error;
    }
  }, [isGuest, updateUsage, showAuthPrompt]);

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

  const createGuestNotebook = useCallback(async <T,>(create: () => Promise<T>): Promise<T> => {
    const run = async () => {
      if (!ready || !guestId || localStorage.getItem(GUEST_ID_KEY) !== guestId) {
        throw new Error('Guest storage unavailable. Refresh and try again.');
      }
      const reserved = await writeUsage('notebooks', undefined, 1, true);
      if (reserved === false) {
        showAuthPrompt('notebooks');
        throw new Error('Guest notebook limit reached.');
      }
      if (!reserved) throw new Error('Guest storage unavailable. Refresh and try again.');
      try {
        return await create();
      } catch (error) {
        await writeUsage('notebooks', undefined, -1);
        throw error;
      }
    };
    // Hold the lock through the local save. A failed save costs no slot.
    return navigator.locks ? navigator.locks.request(LOCK, run) : run();
  }, [ready, guestId, writeUsage, showAuthPrompt]);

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

