import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import apiService from '../services/apiService';
import { useAddSourcesHandlers } from '../components/notebook/hooks/useAddSourcesHandlers';
import { shouldReportNetworkError } from '@/lib/utils/networkError';

/**
 * A hook that checks for unencrypted raw files uploaded by CLI agents
 * into the Agent Dropbox, processes them locally (extracts text, generates embeddings),
 * encrypts them, syncs them to the backend, and then deletes the raw footprint.
 */
export const useAgentIngestion = (notebookId: string | undefined) => {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [isIngesting, setIsIngesting] = useState(false);
  const [ingestionStatus, setIngestionStatus] = useState<string | null>(null);

  // Hook into the main file upload pipeline, ignoring the UI modal states
  const { handleFileUpload } = useAddSourcesHandlers(notebookId, () => {}, false);

  const upload = useRef(handleFileUpload);
  useEffect(() => { upload.current = handleFileUpload; }, [handleFileUpload]);
  const accessToken = session?.access_token;

  useEffect(() => {
    if (!notebookId || !accessToken) return;
    const attempted = new Set<string>();
    let busy = false;

    const controller = new AbortController();
    const checkAndProcessPendingUploads = async () => {
      if (busy || controller.signal.aborted || document.hidden) return;
      busy = true;
      try {
        const { success, pendingUploads } = await apiService.getPendingAgentUploads(notebookId, accessToken, controller.signal);

        if (!controller.signal.aborted && success && Array.isArray(pendingUploads) && pendingUploads.some((item: { id: string }) => !attempted.has(item.id))) {
          setIsIngesting(true);

          for (const pending of pendingUploads) {
            if (controller.signal.aborted) return;
            if (attempted.has(pending.id)) continue;
            setIngestionStatus(`Processing agent file: ${pending.file_name}...`);
            try {
              // 1. Download the raw blob securely
              const fileBlob = await apiService.downloadAgentUpload(pending.id, accessToken);

              // 2. Synthesize a File object for the document processor
              const syntheticFile = new File([fileBlob], pending.file_name, {
                type: pending.mime_type || 'application/octet-stream',
              });

              // 3. Process, encrypt, and push to E2EE Database natively
              if (controller.signal.aborted) return;
              // Avoid creating duplicate failed sources on each poll. Reopen to retry.
              attempted.add(pending.id);
              const saved = await upload.current([syntheticFile], true);
              if (controller.signal.aborted || !saved) continue;

              // 4. Delete the raw file from the backend agent dropbox
              await apiService.deleteAgentUpload(pending.id, accessToken);
            } catch {
              if (!controller.signal.aborted) console.warn('Agent import was interrupted. Reopen this notebook to retry.');
            }
          }

          if (!controller.signal.aborted) setIngestionStatus(null);

          // Force refresh sources list once all pending files are handled
          if (!controller.signal.aborted) {
            queryClient.invalidateQueries({ queryKey: ["sources", notebookId] });
          }
        }
      } catch (err) {
        if (shouldReportNetworkError(err, controller.signal)) console.error("Error during agent ingestion polling:", err);
      } finally {
        busy = false;
        if (!controller.signal.aborted) setIsIngesting(false);
      }
    };

    // Run once on mount and every 30 seconds while the notebook is open
    checkAndProcessPendingUploads();
    const interval = setInterval(checkAndProcessPendingUploads, 30000);

    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [notebookId, accessToken, queryClient]);

  return { isIngesting, ingestionStatus };
};
