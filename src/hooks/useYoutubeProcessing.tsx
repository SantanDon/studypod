import { useGuest } from "@/hooks/useGuest";
import { pastedCaptions } from "@/lib/extraction/pastedCaptions";
import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { localStorageService, LocalSource } from "@/services/localStorageService";
import { extractVideoId, extractYoutubeTranscript } from "@/lib/extraction/youtubeExtractor";
import { useDocumentProcessing } from "@/hooks/useDocumentProcessing";
import { useNotebookGeneration } from "@/hooks/useNotebookGeneration";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { ApiService } from "@/services/apiService";
import { isSourceUsableForGroundedWork } from "@/lib/sources/sourceProcessing";

function parseSourceMetadata(source: LocalSource): Record<string, unknown> {
  const rawMetadata = source.metadata as unknown;
  if (!rawMetadata) return {};
  if (typeof rawMetadata === "string") {
    try {
      return JSON.parse(rawMetadata);
    } catch {
      return {};
    }
  }
  return rawMetadata as Record<string, unknown>;
}

export const useYoutubeProcessing = () => {
  const [isProcessing, setIsProcessing] = useState(false);
  const { toast } = useToast();
  const { processDocumentAsync } = useDocumentProcessing();
  const { generateNotebookContentAsync } = useNotebookGeneration();
  const { createGuestSource } = useGuest();
  const queryClient = useQueryClient();
  const { session } = useAuth();

  const addYoutubeVideoAsSource = async (
    url: string,
    notebookId: string,
    language = 'en',
    transcript?: string,
    onCreate?: () => void,
    onNewSourceBlocked?: () => void,
    onMissingCaptions?: () => void,
    localSpeech?: boolean,
    recoverySourceId?: string,
  ): Promise<boolean> => {
    try {
      setIsProcessing(true);

      if (!url) {
        throw new Error("No URL provided");
      }

      if (!notebookId) {
        throw new Error("Notebook ID is required");
      }

      const videoId = extractVideoId(url);
      if (!videoId) throw new Error("Enter a valid YouTube video URL.");

      // Fetch only this notebook so recovery retains its existing ownership.
      let existingSources: LocalSource[] = [];
      if (session?.access_token) {
        existingSources = await ApiService.fetchSources(notebookId, session.access_token);
      } else {
        existingSources = (await localStorageService.getSources(notebookId)) as LocalSource[];
      }
      const isFirstUsableSource = !existingSources.some(isSourceUsableForGroundedWork);

      const duplicateSource = videoId
        ? existingSources.find((source) => {
            if (recoverySourceId !== undefined && source.id !== recoverySourceId) return false;
            const metadata = parseSourceMetadata(source);
            return source.type === "youtube" && (metadata.videoId === videoId || (source.url && extractVideoId(source.url) === videoId));
          })
        : null;

      // A saved-video repair must never fall back to extraction or creating a new source.
      if (recoverySourceId !== undefined && (!transcript?.trim() || !duplicateSource
        || parseSourceMetadata(duplicateSource).transcriptStatus !== "metadata_only")) {
        toast({ title: "Could not add transcript", description: "Check that the video still needs a transcript in this notebook." });
        return false;
      }

      if (!duplicateSource && onNewSourceBlocked) {
        onNewSourceBlocked();
        return false;
      }

      if (duplicateSource && isSourceUsableForGroundedWork(duplicateSource)) {
        toast({
          title: "Video already added",
          description: `"${duplicateSource.title}" is already in this notebook.`,
        });
        return false;
      }

      if (!transcript) toast({
        title: duplicateSource ? "Retrying YouTube transcript" : "Processing YouTube Video",
        description: "Fetching transcript and metadata...",
      });

      const result = transcript
        ? pastedCaptions(transcript, videoId, duplicateSource?.title)
        : await extractYoutubeTranscript(url, session?.access_token, language);

      if (transcript && localSpeech) {
        result.metadata.transcriptProvider = "whisper-local";
        result.description = "Machine transcript from a local recording. Check against the video.";
      }
      const isMetadataOnly = result.metadata.transcriptStatus === "metadata_only";
      const verification = result.metadata.availabilityReason === "YouTube requires human verification."
        ? "YouTube requires human verification. Paste captions below to continue."
        : undefined;
      if (duplicateSource && isMetadataOnly) {
        onMissingCaptions?.();
        toast({
          title: "Transcript still unavailable",
          description: verification || "Your existing source was kept. Try another caption language, or choose Recording or text for this URL.",
        });
        return false;
      }

      const sourcePayload = {
        title: result.title,
        summary: result.description,
        type: "youtube",
        content: result.content,
        url: result.url,
        processing_status: isMetadataOnly ? "degraded" as const : "processing" as const,
        metadata: {
          sourceType: "youtube-transcript",
          wordCount: result.content.split(/\s+/).length,
          charCount: result.content.length,
          duration: result.metadata.duration,
          originalUrl: result.url,
          videoId: result.metadata.videoId,
          author: result.metadata.author,
          keywords: result.metadata.keywords || [],
          extractedBy: result.metadata.extractedBy,
          transcriptStatus: result.metadata.transcriptStatus,
          transcriptLineCount: result.metadata.transcriptLineCount,
          extractionWarning: result.metadata.extractionWarning,
          transcriptProvider: result.metadata.transcriptProvider,
          transcriptMode: result.metadata.transcriptMode,
          transcriptLanguage: result.metadata.transcriptLanguage,
          availableTranscriptLanguages: result.metadata.availableTranscriptLanguages || [],
          selectedTrackKind: result.metadata.selectedTrackKind,
          transcriptQuality: result.metadata.transcriptQuality,
          timingQuality: result.metadata.timingQuality,
          videoAvailability: result.metadata.videoAvailability,
          availabilityReason: result.metadata.availabilityReason,
          participants: result.metadata.participants || [],
          chapters: result.metadata.chapters || [],
          timestampedTranscript: result.metadata.timestampedTranscript,
          transcriptSegments: result.metadata.transcriptSegments || [],
          supadataBillableRequests: result.metadata.supadataBillableRequests || 0,
          channelId: result.metadata.channelId,
          thumbnail: result.metadata.thumbnail,
          publishedAt: result.metadata.publishedAt,
          canonicalUrl: result.metadata.canonicalUrl,
          providerCapabilities: result.metadata.providerCapabilities,
          sovereign_signal: result.metadata.sovereign_signal,
        }
      };

      // Save the source to API or local storage
      let savedSource: LocalSource;
      if (session?.access_token) {
        savedSource = duplicateSource
          ? await ApiService.updateSource(notebookId, duplicateSource.id, sourcePayload, session.access_token)
          : await ApiService.createSource(notebookId, sourcePayload, session.access_token);
      } else {
        const localSource = duplicateSource
          ? localStorageService.updateSource(duplicateSource.id, { ...sourcePayload, type: "youtube" })
          : await createGuestSource(notebookId, () => localStorageService.createSource({
          notebook_id: notebookId,
          ...sourcePayload,
          type: "youtube" as const
        }));
        if (!localSource) throw new Error("This source no longer exists. Add the video again.");
        savedSource = localSource;
      }
      
      if (!duplicateSource) onCreate?.();
      // Invalidate sources query to refresh UI
      queryClient.invalidateQueries({ queryKey: ["sources", notebookId] });

      if (isMetadataOnly) {
        onMissingCaptions?.();
        toast({
          title: "Video saved without a transcript",
          description: verification || "Chat and Studio need the transcript. Paste captions below or try another language.",
        });
        return true;
      }

      // Pass the transcript directly so it never enters a shared URL cache.
      try {
        await processDocumentAsync({
          sourceId: savedSource.id,
          filePath: result.url,
          content: result.content,
          metadata: sourcePayload.metadata,
          sourceType: "youtube",
          notebookId
        });
        
        if (session?.access_token) {
          await ApiService.updateSource(notebookId, savedSource.id, { processing_status: "completed" }, session.access_token);
        } else {
          localStorageService.updateSource(savedSource.id, { processing_status: "completed" });
        }

        // Invalidate again after processing complete
        queryClient.invalidateQueries({ queryKey: ["sources", notebookId] });

        // Supplying a transcript does not imply permission to send the text to an AI provider.
        if (isFirstUsableSource && !transcript) {
          console.log("🚀 Triggering notebook generation for YouTube source...");
          try {
            // Mark notebook as generating
            if (!session?.access_token) {
              localStorageService.updateNotebook(notebookId, {
                generation_status: "processing",
              });
            }
            queryClient.invalidateQueries({ queryKey: ["notebooks"] });

            await generateNotebookContentAsync({
              notebookId,
              filePath: result.url,
              sourceType: "youtube",
            });

            console.log("✅ Notebook generation completed for YouTube source");
          } catch (genError) {
            console.error("Failed to generate notebook content:", genError);
            // Still mark as completed
            if (!session?.access_token) {
              localStorageService.updateNotebook(notebookId, {
                generation_status: "completed",
              });
            }
          }
          queryClient.invalidateQueries({ queryKey: ["notebooks"] });
        }
        
        toast({
          title: duplicateSource ? "Transcript recovered" : "Video Added",
          description: `Transcript added successfully (${result.metadata.transcriptLineCount || 0} caption lines).`,
        });
        
        return true;
      } catch (processingError) {
        console.error("Error processing YouTube content:", processingError);
        
        if (session?.access_token) {
          await ApiService.updateSource(notebookId, savedSource.id, { processing_status: "failed" }, session.access_token);
        } else {
          localStorageService.updateSource(savedSource.id, { processing_status: "failed" });
        }
        throw processingError;
      }
    } catch (error) {
      console.error("Error adding YouTube video:", error);
      toast({
        title: "Failed to Add Video",
        description: error instanceof Error ? error.message : "Failed to add video. Please try again.",
        variant: "destructive",
      });
      return false;
    } finally {
      setIsProcessing(false);
    }
  };

  return {
    addYoutubeVideoAsSource,
    recoverYoutubeTranscript: (sourceId: string, notebookId: string, url: string, transcript: string, localSpeech?: boolean) =>
      addYoutubeVideoAsSource(url, notebookId, "en", transcript, undefined, undefined, undefined, localSpeech, sourceId),
    isProcessing,
  };
};
