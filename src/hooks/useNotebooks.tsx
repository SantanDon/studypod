import { notebookPollInterval } from '@/lib/notebookPolling';
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuthState } from "@/hooks/useAuthState";
import { useGuest } from "@/hooks/useGuest";
import { useAuth } from "@/hooks/useAuth";
import { localNotebookStore } from "@/integrations/local/localNotebookStore";
import { useSyncTrigger } from "@/hooks/useSyncTrigger";
import { ApiService } from "@/services/apiService";

export const useNotebooks = () => {
  const { user, isSignedIn: isAuthenticated } = useAuthState();
  const { session, loading: authLoading } = useAuth();
  const { isGuest, guestId, createGuestNotebook } = useGuest();
  const queryClient = useQueryClient();
  const { triggerSync } = useSyncTrigger();

  // Get the effective user ID (guest or authenticated)
  const effectiveUserId = user?.id || guestId;

  // ─── READ ──────────────────────────────────────────────────────────────────
  const {
    data: notebooks = [],
    isLoading,
    error,
    isError,
  } = useQuery({
    queryKey: ["notebooks", effectiveUserId, isAuthenticated],
    queryFn: async () => {
      if (!effectiveUserId) {
        console.log("No user or guest found, returning empty notebooks array");
        return [];
      }

      console.log("Fetching notebooks for:", isGuest ? "guest" : "user", effectiveUserId);

      if (isAuthenticated && session?.access_token) {
        console.log("useNotebooks: Fetching from backend API...");
        const rawNotebooks = await ApiService.fetchNotebooks(session.access_token);
        // Map Drizzle camelCase to Supabase-style snake_case the frontend expects
        return rawNotebooks.map((n: Record<string, unknown>) => ({
          ...n,
          example_questions: n.exampleQuestions || n.example_questions,
          generation_status: n.generationStatus || n.generation_status,
          created_at: n.createdAt || n.created_at,
          updated_at: n.updatedAt || n.updated_at,
          user_id: n.userId || n.user_id,
          join_code: n.joinCode || n.join_code,
          joinCode: n.joinCode || n.join_code,
        }));
      } else {
        // Get notebooks from the local store
        console.log("useNotebooks: Fetching from local storage...");
        const notebooksData = await localNotebookStore.getNotebooks(effectiveUserId);
        return notebooksData || [];
      }
    },
    enabled: !authLoading && !!effectiveUserId,
    // Add polling so notebooks created by agents appear automatically
    refetchInterval: query => notebookPollInterval(isAuthenticated, query.state.status),
    retry: (failureCount: number, err: unknown) => {
      // Don't retry on auth errors
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? (err as { message?: string }).message
          : undefined;

      if (msg?.includes("JWT") || msg?.toLowerCase().includes("auth")) {
        return false;
      }
      return failureCount < 3;
    },
  });

  // ─── CREATE ────────────────────────────────────────────────────────────────
  const createNotebook = useMutation({
    mutationFn: async (notebookData: {
      revisionPlanner?: boolean;
      title: string;
      description?: string;
    }) => {
      console.log("Creating notebook with data:", notebookData);
      console.log("Current user:", effectiveUserId);

      if (!effectiveUserId) {
        console.error("No user or guest ID available");
        throw new Error("Unable to create notebook. Please refresh and try again.");
      }

      let data;
      if (isAuthenticated && session?.access_token) {
        data = await ApiService.createNotebook(
          notebookData.title,
          notebookData.description,
          session.access_token
        );
      } else {
        const save = () => localNotebookStore.createNotebook(
          {
            title: notebookData.title,
            description: notebookData.description,
            revisionPlanner: notebookData.revisionPlanner,
          },
          effectiveUserId,
        );
        data = isGuest ? await createGuestNotebook(save) : await save();
      }
      return data;
    },
    onSuccess: (data) => {
      console.log("Mutation success, updating notebook cache");
      // The create flow navigates immediately to the new ID. Seed the active
      // owner's list so the page cannot mistake stale data for a missing notebook.
      if (data && effectiveUserId) {
        const notebook = {
          ...data,
          example_questions: data.exampleQuestions || data.example_questions,
          generation_status: data.generationStatus || data.generation_status,
          created_at: data.createdAt || data.created_at,
          updated_at: data.updatedAt || data.updated_at,
          user_id: data.userId || data.user_id,
          join_code: data.joinCode || data.join_code,
          joinCode: data.joinCode || data.join_code,
        };
        queryClient.setQueryData<Record<string, unknown>[]>(
          ["notebooks", effectiveUserId, isAuthenticated],
          (current = []) =>
            current.some((existing) => existing.id === notebook.id)
              ? current
              : [...current, notebook],
        );
      }
      // Creation returned the authoritative notebook; avoid an immediate list
      // refetch that can still be stale while backend replicas settle.

      // Trigger background sync (even if API, allows EverMemOS sync)
      if (data) {
        triggerSync('notebook', data.id, data, 'create').catch(err => {
          console.error("Failed to trigger sync after creation:", err);
        });
      }
    },
    onError: (error) => {
      console.error("Mutation error:", error);
    },
  });

  const joinNotebook = useMutation({
    mutationFn: async (joinCode: string) => {
      if (!effectiveUserId) {
        throw new Error("Unable to join notebook. Please sign in.");
      }
      if (!isAuthenticated || !session?.access_token) {
        throw new Error("Notebook sharing is only available for cloud-sync accounts. Please sign in.");
      }
      return await ApiService.joinNotebook(joinCode, session.access_token);
    },
    onSuccess: () => {
      console.log("Join success, invalidating queries");
      queryClient.invalidateQueries({ queryKey: ["notebooks", effectiveUserId] });
    }
  });

  return {
    notebooks,
    // A disabled query is not "loading" in TanStack Query. Until cookie auth
    // and the guest identity settle, an empty result is not a missing notebook.
    isLoading: authLoading || !effectiveUserId || isLoading,
    error: (error as Error)?.message || null,
    isError,
    createNotebook: createNotebook.mutate,
    createNotebookAsync: createNotebook.mutateAsync,
    isCreating: createNotebook.isPending,
    joinNotebook: joinNotebook.mutate,
    joinNotebookAsync: joinNotebook.mutateAsync,
    isJoining: joinNotebook.isPending,
  };
};
