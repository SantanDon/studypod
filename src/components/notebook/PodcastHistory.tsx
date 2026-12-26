import React, { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faPlay,
  faTrash,
  faDownload,
  faSpinner,
} from "@fortawesome/free-solid-svg-icons";
import type { PodcastRecord } from "@/services/podcastApiService";
import type { Source } from "@/hooks/useSources";
import { getSourceProcessingStatus, isSourceUsableForGroundedWork } from "@/lib/sources/sourceProcessing";
import { format } from "date-fns";
import { usePodcastHistory } from "@/hooks/usePodcastHistory";
import {
  getResumableTime,
  loadPlaybackCheckpoint,
} from "@/lib/audio/playbackProgress";
import { useToast } from "@/hooks/use-toast";
import { downloadAudioBlob } from "@/lib/audio/downloadAudioBlob";

interface PodcastHistoryProps {
  notebookId: string;
  onPlay: (audioUrl: string, title: string, podcastId: string) => void;
  onDeleted?: (podcastId: string) => void;
  currentAudioUrl?: string | null;
  currentPodcastId?: string | null;
  sources: Source[];
  sourcesLoading: boolean;
  sourcesError: Error | null;
  sourcesFetching: boolean;
  retrySources: () => void;
  onOpenSource?: (source: Source) => void;
}

const formatResumeTime = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
};

export const PodcastHistory: React.FC<PodcastHistoryProps> = ({
  notebookId,
  onPlay,
  onDeleted,
  currentAudioUrl,
  currentPodcastId,
  sources,
  sourcesLoading,
  sourcesError,
  sourcesFetching,
  retrySources,
  onOpenSource,
}) => {
  const { podcasts, isLoading, deletePodcast, isDeleting, loadAudio, loadError, mutationError, retryHistory, isRefreshing } =
    usePodcastHistory(notebookId);
  const { toast } = useToast();
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [preparingDownloadId, setPreparingDownloadId] = useState<string | null>(null);
  const [preparedDownload, setPreparedDownload] = useState<{ podcastId: string; blob: Blob } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const downloadRequestRef = useRef(0);

  useEffect(() => () => {
    downloadRequestRef.current += 1;
  }, []);

  const handlePlay = async (podcast: PodcastRecord) => {
    // Playing another saved episode changes the active history selection.
    // Ignore any outstanding prepare request and discard its prepared blob.
    downloadRequestRef.current += 1;
    setPreparedDownload(null);
    setPreparingDownloadId(null);
    try {
      setLoadingAudioId(podcast.id);
      const blob = await loadAudio(podcast);

      if (blob) {
        const url = URL.createObjectURL(blob);
        onPlay(url, podcast.title, podcast.id);
      } else {
        toast({
          title: "Episode unavailable",
          description:
            "The saved audio file is missing. You can remove this history entry and generate it again.",
          variant: "destructive",
        });
      }
    } catch (error) {
      console.error("Error loading audio:", error);
      toast({
        title: "Could not open episode",
        description: "StudyPod could not load this saved audio file.",
        variant: "destructive",
      });
    } finally {
      setLoadingAudioId(null);
    }
  };

  const handleDownload = async (podcast: PodcastRecord) => {
    if (preparedDownload?.podcastId === podcast.id) {
      const safeTitle = podcast.title.replace(/[^a-z0-9]/gi, "_").toLowerCase();
      // This click follows preparation and retains a fresh user gesture.
      downloadAudioBlob(preparedDownload.blob, safeTitle);
      return;
    }
    if (preparingDownloadId === podcast.id) return;

    const requestId = ++downloadRequestRef.current;
    setPreparedDownload(null);
    setPreparingDownloadId(podcast.id);
    try {
      const blob = await loadAudio(podcast);
      if (requestId === downloadRequestRef.current && blob) {
        setPreparedDownload({ podcastId: podcast.id, blob });
      } else if (requestId === downloadRequestRef.current) {
        toast({ title: 'Episode unavailable', description: 'The saved audio file is missing. You can remove this history entry and generate it again.', variant: 'destructive' });
      }
    } catch (error) {
      console.error("Error downloading audio:", error);
      toast({ title: 'Could not download episode', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' });
    } finally {
      if (requestId === downloadRequestRef.current) setPreparingDownloadId(null);
    }
  };

  const handleDelete = async (podcast: PodcastRecord) => {
    if (confirm("Are you sure you want to delete this podcast?")) {
      try { await deletePodcast(podcast); onDeleted?.(podcast.id); } catch (error) { toast({ title: 'Could not delete episode', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' }); }
    }
  };

  const historyError = loadError || mutationError;
  const errorNotice = historyError ? <div role="alert" className="mb-3 text-sm text-red-600">{historyError instanceof Error ? historyError.message : 'Could not load saved episodes. Please retry.'}{loadError && <button type="button" disabled={isRefreshing} onClick={() => void retryHistory()} className="ml-2 underline">Retry loading episodes</button>}</div> : null;
  if (isLoading) {
    return (
      <div className="text-center p-4 text-gray-500 dark:text-gray-400">
        Loading history...
      </div>
    );
  }

  if (!podcasts || podcasts.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3 text-center text-slate-600 dark:border-border dark:bg-card dark:text-muted-foreground">
        {errorNotice}
        {!loadError && <p className="text-sm">No saved episodes yet.</p>}
      </div>
    );
  }

  const playerVisible = Boolean(currentAudioUrl && currentAudioUrl !== "webspeech_fallback");
  const visibleEpisodes = showAll ? podcasts : playerVisible ? [] : podcasts.slice(0, 1);
  return (
    <div>
      {errorNotice}
      {playerVisible && (
        <button
          type="button"
          aria-expanded={showAll}
          className="my-1 flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-sm font-medium text-indigo-800 hover:bg-indigo-50 dark:text-indigo-200 dark:hover:bg-indigo-950"
          onClick={() => setShowAll((expanded) => !expanded)}
        >
          {showAll ? "Hide saved episodes" : `Saved episodes (${podcasts.length}) and sources`}
          <span aria-hidden="true">{showAll ? "−" : "+"}</span>
        </button>
      )}
      <div className="space-y-2">
        {visibleEpisodes.map((podcast, index) => {
          const checkpoint = loadPlaybackCheckpoint(podcast.id);
          const resumeAt = getResumableTime(checkpoint, podcast.duration);
          const progress =
            podcast.duration && resumeAt > 0
              ? Math.min(100, Math.max(0, (resumeAt / podcast.duration) * 100))
              : 0;
          const isCurrent = currentPodcastId === podcast.id;

          return (
            <div
              key={podcast.id}
              data-testid="saved-episode"
              className={`rounded-xl border px-3 pt-3 pb-1 transition-colors ${
                isCurrent
                  ? "border-indigo-500 bg-indigo-50 dark:border-indigo-600 dark:bg-indigo-950/30"
                  : index === 0
                    ? "border-indigo-200 bg-white dark:border-indigo-900 dark:bg-card"
                    : "border-slate-200 bg-white hover:bg-slate-50 dark:border-border dark:bg-card dark:hover:bg-muted"
              }`}
            >
              <div className="flex items-center space-x-3 overflow-hidden">
                <div className="min-h-11 min-w-11 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300 flex items-center justify-center flex-shrink-0">
                  {loadingAudioId === podcast.id ? (
                    <FontAwesomeIcon
                      icon={faSpinner}
                      spin
                      className="text-xs"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => handlePlay(podcast)}
                      className="min-h-11 min-w-11 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                      aria-label={
                        resumeAt > 0
                          ? `Resume ${podcast.title} at ${formatResumeTime(resumeAt)}`
                          : `Play ${podcast.title}`
                      }
                    >
                      <FontAwesomeIcon
                        icon={faPlay}
                        className="text-xs ml-0.5"
                      />
                    </button>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  {index === 0 && <p className="mb-1 text-xs font-semibold text-indigo-800 dark:text-indigo-300">{resumeAt > 0 ? "Continue listening" : "Latest episode"}</p>}
                  <p className="font-medium text-gray-900 dark:text-gray-100 text-sm truncate">
                    {podcast.title}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {format(
                      new Date(podcast.created_at),
                      "MMM d, yyyy • h:mm a",
                    )}
                    {podcast.duration
                      ? ` • ${Math.max(1, Math.round(podcast.duration / 60))} min`
                      : ""}
                  </p>
                  {resumeAt > 0 && (
                    <>
                      <p className="mt-1 text-xs font-medium text-indigo-800 dark:text-indigo-300">
                        Resume at {formatResumeTime(resumeAt)}
                      </p>
                      <div
                        className="mt-1 h-1 overflow-hidden rounded-full bg-gray-200 dark:bg-zinc-800"
                        aria-hidden="true"
                      >
                        <div
                          className="h-full rounded-full bg-indigo-700"
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-1 border-t border-slate-200 pt-1 text-sm dark:border-border">
                <details className="min-w-0 flex-1 open:basis-full">
                  <summary className="min-h-11 cursor-pointer rounded-md py-3 font-medium text-indigo-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 dark:text-indigo-200">
                    Sources<span className="sr-only"> used for this audio</span> ({podcast.source_ids?.length ?? 0})
                  </summary>
                  {!podcast.source_ids?.length ? (
                    <p className="pb-2 text-slate-600 dark:text-muted-foreground">This saved episode has no recorded source list.</p>
                  ) : sourcesLoading ? (
                    <p role="status" className="pb-2 text-slate-600 dark:text-muted-foreground">Checking recorded sources...</p>
                  ) : sourcesError ? (
                    <div role="alert" className="pb-2 text-slate-700 dark:text-foreground">
                      <p>Could not verify these recorded sources right now.</p>
                      <button type="button" onClick={retrySources} disabled={sourcesFetching} className="min-h-11 rounded-md font-medium text-indigo-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 disabled:opacity-50 dark:text-indigo-200">
                        {sourcesFetching ? "Retrying sources..." : "Retry sources"}
                      </button>
                    </div>
                  ) : (
                    <ul className="space-y-2 pb-2">
                      {podcast.source_ids.map((sourceId, sourceIndex) => {
                        const source = sources.find((item) => item.id === sourceId && item.notebook_id === notebookId);
                        const readyNow = source ? isSourceUsableForGroundedWork(source) : false;
                        return (
                          <li key={`${sourceId}-${sourceIndex}`} className="min-w-0 rounded-lg bg-white/70 px-3 py-2 dark:bg-background/50">
                            {source ? (
                              <>
                                <p className="break-words font-medium text-slate-900 dark:text-foreground">{source.title}</p>
                                <p className="text-xs text-slate-600 dark:text-muted-foreground">
                                  {readyNow ? "Ready now" : `Current status: ${getSourceProcessingStatus(source)}. This does not change which source was recorded for the episode.`}
                                </p>
                                {onOpenSource && (
                                  <button type="button" onClick={() => onOpenSource(source)} className="min-h-11 rounded-md text-left font-medium text-indigo-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 dark:text-indigo-200">
                                    View {source.title} in Sources
                                  </button>
                                )}
                              </>
                            ) : (
                              <p className="break-all text-slate-600 dark:text-muted-foreground">Recorded source {sourceIndex + 1} is no longer in this notebook.</p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </details>

                <div className="ml-auto flex items-center">
                  <button
                    type="button"
                    onClick={() => void handleDownload(podcast)}
                    disabled={preparingDownloadId === podcast.id}
                    className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium text-indigo-800 transition-colors hover:bg-indigo-50 disabled:opacity-60 dark:text-indigo-200 dark:hover:bg-indigo-900/40"
                    aria-label={
                      preparingDownloadId === podcast.id
                        ? `Preparing download for ${podcast.title}`
                        : preparedDownload?.podcastId === podcast.id
                          ? `Download file for ${podcast.title}`
                          : `Prepare download for ${podcast.title}`
                    }
                    title={preparedDownload?.podcastId === podcast.id ? "Download file" : "Prepare download"}
                  >
                    <FontAwesomeIcon
                      icon={preparingDownloadId === podcast.id ? faSpinner : faDownload}
                      spin={preparingDownloadId === podcast.id}
                      aria-hidden="true"
                    />
                    {preparingDownloadId === podcast.id ? "Preparing…" :
                      preparedDownload?.podcastId === podcast.id ? "Download file" : "Download"}
                  </button>
                <button
                  onClick={() => handleDelete(podcast)}
                  disabled={isDeleting}
                  className="min-h-11 min-w-11 p-2 text-gray-500 hover:text-red-600 dark:hover:text-red-400 rounded-full hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                  aria-label={`Delete ${podcast.title}`}
                  title="Delete"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-xs" />
                </button>
                </div>
                {preparedDownload?.podcastId === podcast.id && (
                  <span role="status" className="basis-full pb-2 text-xs text-muted-foreground">
                    Audio ready. Select Download file to save it.
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {!playerVisible && podcasts.length > 1 && (
        <button
          type="button"
          className="mt-1 min-h-11 w-full rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={() => setShowAll((expanded) => !expanded)}
          aria-expanded={showAll}
        >
          {showAll ? "Show latest only" : `Show all ${podcasts.length} episodes`}
        </button>
      )}
    </div>
  );
};
