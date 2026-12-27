import { useMemo } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useGuest } from '@/hooks/useGuest';
import { audiobookWorkspace } from '@/stores/audiobookStore';

export function useAudiobookWorkspace() {
  const { user, loading } = useAuth();
  const { guestId } = useGuest();
  const accountId = user?.id;
  const listener = accountId ? JSON.stringify(['account', accountId])
    : !loading && guestId ? JSON.stringify(['guest', guestId]) : null;
  return useMemo(() => ({ listener, store: audiobookWorkspace(listener) }), [listener]);
}
