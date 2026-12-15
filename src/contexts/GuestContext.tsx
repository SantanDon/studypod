import { useState, useEffect, ReactNode, useCallback } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useEncryptionStore } from '@/stores/encryptionStore';
import { GuestUsage, getInitialUsage, generateGuestId, GUEST_LIMITS, normalizeGuestUsage, safeSetItem } from '@/lib/utils/contextUtils';
import { GuestContext, GuestContextType, GuestNotebookUsage } from './GuestContextInstance';

const STORAGE_KEY = 'guest_mode_data';
const GUEST_ID_KEY = 'guest_id';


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

  // Initialize once auth has resolved; storage/identity failures keep guest gates closed.
  useEffect(() => {
    if (authLoading || isInitialized || isSignedIn) return;
    try {
      const storedId = localStorage.getItem(GUEST_ID_KEY);
      const storedData = localStorage.getItem(STORAGE_KEY);
      const id = storedId || generateGuestId();
      setGuestId(id);
      if (!storedId && !safeSetItem(GUEST_ID_KEY, id)) {
        throw new Error('Unable to persist guest identity');
      }
      if (storedData) {
        const parsed = JSON.parse(storedData);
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
        setUsage(normalizeGuestUsage(parsed.usage));
        setNotebookUsage(Object.fromEntries(entries.map(([id, entry]) => {
          const { notebooks: _notebooks, ...counts } = normalizeGuestUsage(entry);
          return [id, counts];
        })));
      }
    } catch (error) {
      setUsageAvailable(false);
      console.error('Unable to initialize guest allowance:', error);
    } finally {
      setIsInitialized(true);
    }
  }, [authLoading, isSignedIn, isInitialized]);

  // Persist guest data
  useEffect(() => {
    if (isInitialized && usageAvailable && !isSignedIn && guestId) {
      if (!safeSetItem(STORAGE_KEY, JSON.stringify({
        usage,
        notebookUsage,
      }))) setUsageAvailable(false);
    }
  }, [usage, notebookUsage, guestId, isSignedIn, isInitialized, usageAvailable]);
  // Save guestId to localStorage when it changes
  useEffect(() => {
    if (guestId && !isSignedIn) {
      if (!safeSetItem(GUEST_ID_KEY, guestId)) setUsageAvailable(false);
    }
  }, [guestId, isSignedIn]);

  const isGuest = !isSignedIn;

  // Calculate remaining quotas
  const remainingNotebooks = Math.max(0, GUEST_LIMITS.notebooks - usage.notebooks);

  // Check permissions
  const canCreateNotebook = isSignedIn || (isInitialized && usageAvailable && remainingNotebooks > 0);

  const incrementUsage = useCallback((type: keyof GuestUsage, notebookId?: string) => {
    if (isSignedIn || !isInitialized || !usageAvailable) return;

    setUsage(prev => ({
      ...prev,
      [type]: prev[type] + 1,
    }));

    // Track per-notebook usage
    if (notebookId && type !== 'notebooks') {
      setNotebookUsage(prev => ({
        ...prev,
        [notebookId]: {
          sources: 0,
          messages: 0,
          ...prev[notebookId],
          [type]: (prev[notebookId]?.[type] || 0) + 1,
        },
      }));
    }
  }, [isSignedIn, isInitialized, usageAvailable]);

  const releaseSourceSlot = useCallback((notebookId: string) => {
    if (!isGuest || !isInitialized || !usageAvailable || !notebookId) return;

    setUsage(prev => ({ ...prev, sources: Math.max(0, prev.sources - 1) }));
    setNotebookUsage(prev => ({
      ...prev,
      [notebookId]: {
        ...prev[notebookId],
        sources: Math.max(0, (prev[notebookId]?.sources || 0) - 1),
        messages: prev[notebookId]?.messages || 0,
      },
    }));
  }, [isGuest, isInitialized, usageAvailable]);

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
    usageAvailable: isInitialized && usageAvailable,
    guestId,
    usage,
    canCreateNotebook,
    remainingNotebooks,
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

