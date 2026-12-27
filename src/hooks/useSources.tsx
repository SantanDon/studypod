import { notebookPollInterval } from '@/lib/notebookPolling';
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  localStorageService,
  LocalSource,
} from "@/services/localStorageService";
import { localSourcesFor, requireLocalOwner, sourceQueryKey, useSourceOwner } from "@/hooks/useSourceOwner";
import { useGuest } from "@/hooks/useGuest";
import { ApiService } from "@/services/apiService";
import { useEffect } from "react";
import { getInitialSourceProcessingState, getPendingEbookRecoveryUpdates, type SourceProcessingStatus } from "@/lib/sources/sourceProcessing";

export interface Source extends LocalSource {
  author_name?: string;
}

export function normalizeSourceRecord(source: Record<string, unknown>): Source {
  return {
    ...source,
    created_at:
      source.createdAt || source.created_at || new Date().toISOString(),
    updated_at:
      source.updatedAt || source.updated_at || new Date().toISOString(),
    file_path: source.filePath || source.file_path,
    file_size: source.fileSize || source.file_size,
    processing_status:
      source.processingStatus || source.processing_status || "pending",
    notebook_id: source.notebookId || source.notebook_id,
    user_id: source.userId || source.user_id,
  } as unknown as Source;
}

export function upsertSourceCache(
  current: Source[],
  incoming: Source,
): Source[] {
  const found = current.some((source) => source.id === incoming.id);
  const next = found
    ? current.map((source) => (source.id === incoming.id ? incoming : source))
    : [incoming, ...current];
  return next.sort(
    (a, b) =>
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

export const useSources = (notebookId?: string) => {
  const { owner, session, isCurrent } = useSourceOwner();
  const { createGuestSource, releaseSourceSlot } = useGuest();
  const key = sourceQueryKey(notebookId, owner);
  const queryClient = useQueryClient();

  const {
    data: sources = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: key,
    queryFn: async () => {
      if (!notebookId || !isCurrent()) return [];

      let sources: Source[];

      if (session?.access_token) {
        console.log("useSources: Fetching from cloud...");
        const rawSources = await ApiService.fetchSources(
          notebookId,
          session.access_token,
        );
        // Map Drizzle camelCase to Supabase-style snake_case the frontend expects
        sources = rawSources.map((source: Record<string, unknown>) =>
          normalizeSourceRecord(source),
        );
      } else {
        console.log("useSources: Fetching from local storage...");
        sources = localSourcesFor(notebookId, owner);
      }

      // Sort by creation date (newest first)
      return sources.sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    },
    enabled: !!notebookId && !!owner,
    refetchInterval: query => notebookPollInterval(owner?.kind === "account", query.state.status, query.state.data),
  });

  // Refresh sources when notebook or user changes
  useEffect(() => {
    if (!notebookId || !owner) return;

    console.log("Refreshing sources for notebook:", notebookId);

    // Invalidate queries to refetch sources
    queryClient.invalidateQueries({ queryKey: ["sources", notebookId] });
  }, [notebookId, owner, queryClient]);

  function publishSource(id: string, source: Source) {
    if (!isCurrent()) return;
    const normalized = normalizeSourceRecord(source as unknown as Record<string, unknown>);
    queryClient.setQueryData<Source[]>(sourceQueryKey(id, owner), (current = []) =>
      upsertSourceCache(current, normalized),
    );
    void queryClient.invalidateQueries({ queryKey: ["sources", id] });
  }

  const addSource = useMutation({
    mutationKey: [...key, "add"],
    mutationFn: async (sourceData: {
      notebookId: string;
      title: string;
      type:
        | "pdf"
        | "doc"
        | "text"
        | "website"
        | "youtube"
        | "audio"
        | "image"
        | "ebook";
      content?: string;
      url?: string;
      file_path?: string;
      file_size?: number;
      processing_status?: SourceProcessingStatus;
      metadata?: unknown;
    }) => {
      if (!isCurrent()) throw new Error("User not authenticated");

      const title =
        sourceData.title &&
        !sourceData.title.includes("extraction failed") &&
        !sourceData.title.includes("Unable to extract text") &&
        !sourceData.title.includes("PDF contains no extractable text")
          ? sourceData.title
          : sourceData.file_path
            ? sourceData.file_path
                .split("/")
                .pop()
                ?.replace(/\.[^/.]+$/, "") || "Document"
            : "New Source";

      let newSource: Source;
      const initialProcessing = getInitialSourceProcessingState(
        sourceData.type,
        sourceData.content,
        sourceData.metadata,
        sourceData.processing_status,
      );

      if (session?.access_token) {
        // Create source in postgres db via ApiService
        const newId = crypto.randomUUID();
        const apiPayload = {
          id: newId,
          title,
          type: sourceData.type as
            "pdf" | "text" | "website" | "youtube" | "audio" | "image",
          content: sourceData.content,
          url: sourceData.url,
          file_path: sourceData.file_path,
          file_size: sourceData.file_size,
          processing_status: initialProcessing.processing_status,
          metadata: initialProcessing.metadata,
        };
        newSource = (await ApiService.createSource(
          sourceData.notebookId,
          apiPayload,
          session.access_token,
        )) as Source;
      } else {
        requireLocalOwner(sourceData.notebookId, owner);
        newSource = (await createGuestSource(sourceData.notebookId, () => localStorageService.createSource({
          notebook_id: sourceData.notebookId,
          title,
          type: sourceData.type,
          content: sourceData.content,
          url: sourceData.url,
          file_path: sourceData.file_path,
          file_size: sourceData.file_size,
          processing_status: initialProcessing.processing_status,
          metadata: initialProcessing.metadata,
        }))) as Source;
      }

      publishSource(sourceData.notebookId, newSource);
      return newSource;
    },
  });

  const updateSource = useMutation({
    mutationKey: [...key, "update"],
    mutationFn: async ({
      sourceId,
      updates,
    }: {
      sourceId: string;
      updates: {
        title?: string;
        file_path?: string;
        processing_status?: SourceProcessingStatus;
        content?: string;
        metadata?: unknown;
      };
    }) => {
      if (!isCurrent() || !notebookId) throw new Error("Notebook unavailable");
      let updatedSource: Source | null;

      if (session?.access_token) {
        const res = await ApiService.updateSource(
          notebookId,
          sourceId,
          updates as Record<string, unknown>,
          session.access_token,
        );
        updatedSource = res as Source;
      } else {
        if (!localSourcesFor(notebookId, owner).some(source => source.id === sourceId)) {
          throw new Error("Source not found");
        }
        updatedSource = (await localStorageService.updateSource(
          sourceId,
          updates as Partial<LocalSource>,
        )) as Source | null;
      }

      if (!updatedSource) {
        throw new Error("Source not found");
      }

      publishSource(notebookId, updatedSource);
      return updatedSource;
    },
  });

  // Called only for a new file whose extracted text never fit on this device.
  // Recheck ownership and the durable record before releasing its reservation.
  const discardEmptyGuestUpload = async (sourceId: string) => {
    if (!notebookId || !isCurrent() || owner?.kind !== "guest") return false;
    const row = localSourcesFor(notebookId, owner).find(source => source.id === sourceId);
    if (!row || row.content || row.file_path || row.url ||
        (row.processing_status !== "pending" && row.processing_status !== "uploading")) return false;
    if (!localStorageService.deleteSource(sourceId)) return false;
    queryClient.setQueryData<Source[]>(key, current => current?.filter(source => source.id !== sourceId));
    await releaseSourceSlot(notebookId);
    return true;
  };

  const retrySources = async () => {
    if (!isCurrent()) throw new Error("Notebook unavailable");
    const refreshed = await refetch();
    if (!isCurrent()) throw new Error("Notebook unavailable");
    const pendingEbooks = (refreshed.data || [])
      .map((source) => ({ source, updates: getPendingEbookRecoveryUpdates(source) }))
      .filter((entry): entry is { source: Source; updates: NonNullable<typeof entry.updates> } => Boolean(entry.updates));

    if (pendingEbooks.length === 0) return refreshed;

    const recoveryResults = await Promise.allSettled(pendingEbooks.map(({ source, updates }) =>
      updateSource.mutateAsync({ sourceId: source.id, updates }),
    ));
    const failedRecovery = recoveryResults.find((result) => result.status === 'rejected');
    if (failedRecovery?.status === 'rejected') throw failedRecovery.reason;

    if (!isCurrent()) throw new Error("Notebook unavailable");
    return refetch();
  };

  return {
    sources,
    isLoading: isLoading || (!!notebookId && !owner),
    isFetching,
    error,
    retrySources,
    addSource: addSource.mutate,
    addSourceAsync: addSource.mutateAsync,
    discardEmptyGuestUpload,
    isAdding: addSource.isPending,
    updateSource: updateSource.mutate,
    updateSourceAsync: updateSource.mutateAsync,
    isUpdating: updateSource.isPending,
  };
};
