import { useLayoutEffect, useMemo, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useAuthState } from "@/hooks/useAuthState";
import { useGuest } from "@/hooks/useGuest";
import { localStorageService, type LocalSource } from "@/services/localStorageService";

type SourceOwner = { kind: "account" | "local" | "guest"; id: string };

export function sourceQueryKey(notebookId: string | undefined, owner: SourceOwner | null) {
  return ["sources", notebookId, owner?.kind ?? "pending", owner?.id ?? null] as const;
}

// Local records are indexed by notebook alone. Check ownership before reading or
// editing them, including when the device's guest identity has changed.
export function requireLocalOwner(notebookId: string, owner: SourceOwner | null) {
  if (!owner || owner.kind === "account" || localStorageService.getNotebook(notebookId)?.user_id !== owner.id) {
    throw new Error("This notebook is unavailable for the current user.");
  }
}

export function localSourcesFor(notebookId: string, owner: SourceOwner | null) {
  requireLocalOwner(notebookId, owner);
  return localStorageService.getSources(notebookId).filter((source: LocalSource & { user_id?: string }) =>
    source.user_id === undefined || source.user_id === owner?.id,
  );
}

export function useSourceOwner() {
  const { user, session, loading } = useAuth();
  const { authMethod, user: unified } = useAuthState();
  const { guestId, isGuest } = useGuest();
  const accountId = user?.id;
  const sessionId = session?.user?.id;
  const hasSession = !!session;
  const remote = !!session?.access_token;
  const localId = unified?.id;

  // Session refresh keeps the same owner. Changing identities invalidates
  // callbacks even if the original owner later returns to this notebook.
  const owner = useMemo<SourceOwner | null>(() => {
    if (loading) return null;
    if (accountId || hasSession) {
      if (!accountId || sessionId !== accountId) return null;
      return { kind: remote ? "account" : "local", id: accountId };
    }
    if (authMethod === "encryption" && localId) return { kind: "local", id: localId };
    return isGuest && guestId ? { kind: "guest", id: guestId } : null;
  }, [loading, accountId, hasSession, sessionId, remote, authMethod, localId, isGuest, guestId]);

  const active = useRef(owner);
  useLayoutEffect(() => {
    active.current = owner;
    return () => { active.current = null; };
  }, [owner]);
  const isCurrent = () => !!owner && active.current === owner;
  return { owner, isCurrent, session };
}
