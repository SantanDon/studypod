import { ScanOriginal } from "./ScanOriginal";
import { remainingScanWords, nextScanWord } from "@/lib/extraction/scanWord";
import { prepareSourceNarration, sourceMetadata } from '@/lib/audio/sourceNarration';
import { hasNarrationManifest, useStudioAudioCommands } from '@/lib/audio/studioAudioCommands';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  FileAudio,
  Headphones,
  Library,
  Loader2,
  Plus,
  RefreshCcw,
  Share2,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSources } from "@/hooks/useSources";
import { useNotebooks } from "@/hooks/useNotebooks";
import { useNotebookUpdate } from "@/hooks/useNotebookUpdate";
import { useAuth } from "@/hooks/useAuth";
import { useGuest } from "@/hooks/useGuest";
import { AudiobookJob, useAudiobookStore } from "@/stores/audiobookStore";
import { toast } from "sonner";
import type { Source } from "@/types/domain/Source";
import { API_BASE_URL } from "@/config/api";
import {
  formatChapterTitle,
  formatDisplayTitle,
} from "@/lib/utils/displayTitle";
import { shareAudioFile } from "@/lib/audio/shareAudioFile";
import { shouldReportNetworkError } from "@/lib/utils/networkError";
import AudiobookDirectionPanel, {
  type LiteraryPresetDetail,
} from "./AudiobookDirectionPanel";
import { sampleChapter } from "@/lib/audio/sampleChapter";
import AudioPlayer from "./AudioPlayer";
import AudiobookChapterPlayer from "./AudiobookChapterPlayer";
import type { AudiobookPlaybackManifest } from "@/lib/audio/audiobookPlayback";

// Saved renders are server resources, not browser worker jobs. Never insert a
// recovered render into the job store or let discovery replace a new execution.
export function useSavedAudiobookRender({
  identity, fileName, hasLocalJob, authHeaders,
}: {
  identity: string;
  fileName?: string;
  hasLocalJob: boolean;
  authHeaders: () => Record<string, string>;
}) {
  const enabled = Boolean(fileName && !hasLocalJob);
  const scope = JSON.stringify([identity, fileName, hasLocalJob]);
  const [result, setResult] = useState<{
    scope: string; manifest: AudiobookPlaybackManifest | null;
    loading: boolean; error: string | null;
  } | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let current = true;
    setResult({ scope, manifest: null, loading: true, error: null });
    void (async () => {
      try {
        const response = await fetch(
          `${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName!)}/playback-manifest`,
          { headers: authHeaders(), credentials: "include", cache: "no-store", signal: controller.signal },
        );
        if (response.status === 404) {
          if (current) setResult({ scope, manifest: null, loading: false, error: null });
          return;
        }
        if (!response.ok) throw new Error("Could not check your saved audiobook. Try again.");
        const manifest = await response.json() as AudiobookPlaybackManifest;
        if (manifest.fileName !== fileName) throw new Error("The saved audiobook did not match this book.");
        if (current) setResult({ scope, manifest: manifest.renderId ? manifest : null, loading: false, error: null });
      } catch (error) {
        if (current) setResult({ scope, manifest: null, loading: false,
          error: error instanceof Error ? error.message : "Could not check your saved audiobook. Try again." });
      }
    })();
    return () => { current = false; controller.abort(); };
  }, [enabled, scope, fileName, authHeaders, revision]);

  const active = enabled && result?.scope === scope ? result : null;
  return {
    manifest: active?.manifest ?? null,
    loading: enabled && (active?.loading ?? true),
    error: active?.error ?? null,
    retry: () => setRevision(value => value + 1),
  };
}

const pendingFullBookStarts = new Set<string>();

interface AudiobookViewProps {
  notebookId: string;
  onClose?: () => void;
}

type ChapterMeta = {
  id: string;
  title?: string;
  order?: number;
  charCount?: number;
  wordCount?: number;
  narrationCharCount?: number;
  pageStart?: number;
  pageEnd?: number;
  sectionKind?: string;
  level?: number;
  parentId?: string | null;
  narratable?: boolean;
  contentHash?: string;
};

type BookMetadata = {
  author?: string;
  description?: string;
  chapters?: ChapterMeta[];
  fileName?: string;
  format?: string;
  structure?: {
    strategy?: string;
    confidence?: number;
    detectedHeadingCount?: number;
    repeatedFurniturePatterns?: number;
    removedFurnitureLines?: number;
  };
  stats?: {
    chapterCount?: number;
    narratableChapterCount?: number;
    pageCount?: number;
    wordCount?: number;
    charCount?: number;
    narrationWordCount?: number;
  };
  narrationDirection?: {
    recommendedPreset?: string;
    confidence?: number;
    rationale?: string;
    signals?: Record<string, number>;
  };
  pronunciationCandidates?: Array<{
    term: string;
    occurrences?: number;
    suggestedPronunciation?: string;
  }>;
};

type AudiobookSource = Source & {
  type: string;
  metadata?: BookMetadata | string | null;
};

type VoiceDetail = {
  name?: string;
  language?: string;
  gender?: string;
  quality?: string;
  provider?: string;
  recommended?: boolean;
  requiresReference?: boolean;
  legacy?: boolean;
  diagnostic?: boolean;
};

type ProviderDetail = {
  name?: string;
  available?: boolean;
  configured?: boolean;
  description?: string;
  referenceVoiceConfigured?: boolean;
  warming?: boolean;
  modelStatus?: string;
  health?: {
    status?: string;
    device?: string;
    model?: { status?: string };
  } | null;
};

type AudiobookRuntimeCapabilities = {
  enabled?: boolean;
  localBeta?: boolean;
  bookIngestion?: boolean;
  chapterPreview?: boolean;
  fullGeneration?: boolean;
  durableJobs?: boolean;
  reason?: string | null;
};

type FullBookJobStatus = {
  status?: "processing" | "paused" | "completed" | "failed" | "cancelled";
  renderId?: string;
  renderStatus?: string;
  cancelled?: boolean;
  cancelling?: boolean;
  workerActive?: boolean;
  alreadyCancelled?: boolean;
  code?: string;
  phase?: string;
  progress?: number;
  url?: string;
  playbackManifestUrl?: string;
  error?: string;
  activeChapterTitle?: string | null;
  completedChapters?: number;
  availableChapterCount?: number;
  chapterCount?: number;
  cachedChapters?: number;
  canPlay?: boolean;
  resumed?: boolean;
  reused?: boolean;
  activeChunk?: number;
  activeChunkCount?: number;
  cachedAudioChunks?: number;
  activeSegmentKind?: string | null;
  requestedStyle?: string;
  style?: string;
  literaryDirection?: BookMetadata["narrationDirection"];
  pronunciationCount?: number;
  estimatedDurationMinutes?: number;
  durationSeconds?: number;
  outputFormat?: "mp3" | "m4b" | "wav";
  fileSizeBytes?: number;
  startedAt?: string;
  completedAt?: string;
};

const parseMetadata = (metadata: AudiobookSource["metadata"]): BookMetadata => {
  const original = sourceMetadata(metadata);
  return { ...original, ...sourceMetadata(original.narration) } as BookMetadata;
};

const formatListeningTime = (minutes?: number) => {
  if (!minutes || minutes < 1) return null;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${minutes} min`;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
};

const formatActualDuration = (seconds?: number) => {
  if (!seconds || seconds < 1) return "Duration unavailable";
  if (seconds < 59.5) return Math.round(seconds) + " sec";
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return minutes + " min";
  return remainder ? hours + " hr " + remainder + " min" : hours + " hr";
};

const formatFileSize = (bytes?: number) => {
  if (!bytes) return null;
  const megabytes = bytes / (1024 * 1024);
  return megabytes >= 1024
    ? `${(megabytes / 1024).toFixed(1)} GB`
    : `${megabytes.toFixed(1)} MB`;
};

const resolveDownloadUrl = (url: string) => {
  if (/^https?:\/\//i.test(url) || url.startsWith("blob:")) return url;
  if (url.startsWith("/api/") && API_BASE_URL !== "/api") {
    return `${API_BASE_URL.replace(/\/api\/?$/, "")}${url}`;
  }
  return url;
};

const DOWNLOAD_OBJECT_URL_CLEANUP_DELAY_MS = 1000;

export function triggerAudiobookDownload(
  href: string,
  fileName: string,
  revokeAfterDownload = false,
) {
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // The browser consumes the object URL asynchronously after click. Revoking
    // it in the same task can cancel the download before it is handed off.
    if (revokeAfterDownload) {
      window.setTimeout(
        () => URL.revokeObjectURL(href),
        DOWNLOAD_OBJECT_URL_CLEANUP_DELAY_MS,
      );
    }
  }
}

export default function AudiobookView({
  notebookId,
  onClose,
}: AudiobookViewProps) {
  const { sources, addSourceAsync, updateSourceAsync } = useSources(notebookId);
  const audioOptionsRef = useRef<HTMLDetailsElement>(null);
  const currentSourcesRef = useRef(sources);
  currentSourcesRef.current = sources;
  const { notebooks } = useNotebooks();
  const { updateNotebook } = useNotebookUpdate();
  const { session, user } = useAuth();
  const { guestId } = useGuest();
  const currentNotebook = notebooks.find(
    (notebook: { id: string }) => notebook.id === notebookId,
  );

  const {
    selectedVoice,
    setSelectedVoice,
    selectedStyle,
    setSelectedStyle,
    outputFormat,
    setOutputFormat,
    includeFraming,
    setIncludeFraming,
    selectedProvider,
    setSelectedProvider,
    isGenerating,
    setGenerating,
    currentChapterId,
    setCurrentChapterId,
    currentBookId,
    setCurrentBookId,
    audioUrl,
    setAudioUrl,
    setNotebookId,
    jobs,
    pronunciationsByBook,
    setPronunciations,
    upsertJob,
    updateJob,
    clearJob,
  } = useAudiobookStore();

  const [voices, setVoices] = useState<string[]>([]);
  const [voiceDetails, setVoiceDetails] = useState<Record<string, VoiceDetail>>(
    {},
  );
  const [literaryPresets, setLiteraryPresets] = useState<
    Record<string, LiteraryPresetDetail>
  >({});
  const [providers, setProviders] = useState<Record<string, ProviderDetail>>(
    {},
  );
  const [runtimeCapabilities, setRuntimeCapabilities] =
    useState<AudiobookRuntimeCapabilities | null>(null);
  const [gutenbergId, setGutenbergId] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [scanProgress, setScanProgress] = useState("");
  const [scanDraft, setScanDraft] = useState<{ file: File; name: string; pages: string[]; words: string[][]; prepareSample?: boolean; edited?: boolean; scores: (number | undefined)[]; flagged: number[]; reviewPages: number[]; index: number } | null>(null);
  const scanEditor = useRef<HTMLTextAreaElement>(null);
  const wordAnnouncement = useRef<HTMLSpanElement>(null);
  const scanSuggestions = scanDraft ? remainingScanWords(scanDraft.pages[scanDraft.index], scanDraft.words[scanDraft.index]) : [];
  function selectSuggestion(requested?: string) {
    const editor = scanEditor.current;
    if (!editor) return;
    const match = nextScanWord(editor.value, requested ? [requested] : scanSuggestions, editor.selectionEnd);
    if (!match) return;
    const { position, word } = match;
    if (wordAnnouncement.current) {
      wordAnnouncement.current.textContent = 'Selected ' + word + ', character ' + (position + 1);
    }
    // A selection alone may stay below the fold. Measure wrapped
    // text at the editor's real width without changing its value.
    const mirror = document.createElement("div");
    const style = getComputedStyle(editor);
    Object.assign(mirror.style, {
      position: "fixed", visibility: "hidden", whiteSpace: "pre-wrap",
      overflowWrap: "break-word", boxSizing: "border-box",
      font: style.font, lineHeight: style.lineHeight, padding: style.padding,
      letterSpacing: style.letterSpacing, width: editor.clientWidth + "px",
    });
    mirror.textContent = editor.value.slice(0, position);
    const marker = document.createElement("span");
    marker.textContent = word;
    mirror.append(marker);
    document.body.append(mirror);
    const top = marker.offsetTop;
    mirror.remove();
    editor.focus();
    editor.setSelectionRange(position, position + word.length);
    editor.scrollTop = Math.max(0, top - editor.clientHeight / 2);
  }

  const closeScanReview = () => {
    if (isUploadingBook) return;
    if (scanDraft?.edited && !window.confirm("Discard your PDF corrections? Choose Cancel to keep reviewing or save the text locally.")) return;
    setScanDraft(null);
  };
  const scanController = useRef<AbortController | null>(null);
  useEffect(() => () => scanController.current?.abort(), []);
  const [isUploadingBook, setIsUploadingBook] = useState(false);
  const [isWarmingExpressive, setIsWarmingExpressive] = useState(false);
  const [playbackMediaId, setPlaybackMediaId] = useState<string | null>(null);
  const [playbackTitle, setPlaybackTitle] = useState("Audiobook");
  const [chapterSelection, setChapterSelection] = useState<{
    bookId: string | null;
    chapterIds: string[];
  }>({ bookId: null, chapterIds: [] });
  const bookUploadRef = useRef<HTMLInputElement>(null);
  const audioCommand = useStudioAudioCommands((state) => state.requests[notebookId]);

  const ebooks = useMemo(
    () =>
      (sources || [])
        .map((source) => ({
          ...source,
          metadata: parseMetadata(
            source.metadata as AudiobookSource["metadata"],
          ),
        }))
        .filter(
          (source) => hasNarrationManifest(source),
        ) as AudiobookSource[],
    [sources],
  );

  const selectedBook =
    ebooks.find((book) => book.id === currentBookId) || ebooks[0] || null;
  const selectedBookMetadata = selectedBook
    ? parseMetadata(selectedBook.metadata)
    : {};
  const selectedBookTitle = selectedBook
    ? formatDisplayTitle(selectedBook.title, "Imported book")
    : "";
  const selectedBookJob = selectedBook ? jobs[selectedBook.id] : undefined;
  const selectedChapterIds = chapterSelection.bookId === selectedBook?.id
    ? chapterSelection.chapterIds
    : [];
  const selectedSections = (selectedBookMetadata.chapters || []).filter(
    (chapter) => chapter.narratable !== false && selectedChapterIds.includes(chapter.id),
  );
  const selectedBookPronunciations = selectedBook
    ? pronunciationsByBook[selectedBook.id] || []
    : [];
  const selectedPreviewChapter = sampleChapter(selectedBookMetadata.chapters);
  const notebookJobs = useMemo(
    () => Object.values(jobs).filter((job) => job.notebookId === notebookId),
    [jobs, notebookId],
  );
  const pollingJobIds = JSON.stringify(
    notebookJobs
      .filter((job) => job.status === "processing" || job.workerActive)
      .map((job) => [job.bookId, job.jobId])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
  const effectiveProvider =
    selectedVoice === "mock_narrator" ? "mock" : selectedProvider;
  const audiobookRuntimeAvailable = runtimeCapabilities?.enabled === true && runtimeCapabilities?.fullGeneration === true;
  const authToken = session?.access_token || guestId || "guest_audiobook_local";
  const authHeaders = useCallback(
    () => ({ Authorization: `Bearer ${authToken}` }),
    [authToken],
  );
  const jsonHeaders = useCallback(
    () => ({ "Content-Type": "application/json", ...authHeaders() }),
    [authHeaders],
  );
  const savedRender = useSavedAudiobookRender({
    identity: JSON.stringify([user?.id || guestId, notebookId, selectedBook?.id]),
    fileName: selectedBookMetadata.fileName,
    hasLocalJob: Boolean(selectedBookJob),
    authHeaders,
  });

  const [playerManifest, setPlayerManifest] = useState<AudiobookPlaybackManifest | null>(null);
  const currentRenderId = selectedBookJob?.renderId || savedRender.manifest?.renderId;
  const activeManifest = currentRenderId && playerManifest?.renderId === currentRenderId
    ? playerManifest
    : savedRender.manifest;
  const recordedSections = useMemo(
    () => new Set(activeManifest?.chapters?.filter(section => section.audioUrl).map(section => section.id)),
    [activeManifest],
  );

  const selectableVoices = useMemo(
    () =>
      voices.filter(
        (voice) =>
          !voiceDetails[voice]?.legacy && !voiceDetails[voice]?.diagnostic,
      ),
    [voiceDetails, voices],
  );

  useEffect(() => {
    setNotebookId(notebookId);
  }, [notebookId, setNotebookId]);

  useEffect(() => {
    if (ebooks.length === 0) {
      if (currentBookId !== null) setCurrentBookId(null);
      return;
    }
    if (!currentBookId || !ebooks.some((book) => book.id === currentBookId)) {
      setCurrentBookId(ebooks[0].id);
    }
  }, [currentBookId, ebooks, setCurrentBookId]);

  const refreshVoiceProviders = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(`${API_BASE_URL}/audiobook/voices`, {
        headers: authHeaders(),
        signal,
      });
      if (!response.ok) {
        let message = "Book upload failed";
        try {
          const body = await response.json();
          if (typeof body?.error === "string" && body.error.trim()) {
            message = body.error.trim();
          }
        } catch {
          // Keep the fallback for non-JSON proxy or network error responses.
        }
        throw new Error(message);
      }
      const data = await response.json();
      if (signal?.aborted) return;
      setVoices(Array.isArray(data.voices) ? data.voices : []);
      setVoiceDetails(data.voiceDetails || {});
      setLiteraryPresets(data.literaryPresets || {});
      setProviders(data.providers || {});
      setRuntimeCapabilities(data.capabilities || null);
    },
    [authHeaders],
  );

  useEffect(() => {
    const controller = new AbortController();
    const fetchVoices = async () => {
      try {
        await refreshVoiceProviders(controller.signal);
      } catch (error) {
        if (shouldReportNetworkError(error, controller.signal)) {
          console.error("Failed to load audiobook voices", error);
          setRuntimeCapabilities({ enabled: false, fullGeneration: false, reason: 'The narration service could not be reached. No audiobook has been created.' });
        }
      }
    };
    fetchVoices();
    const interval = window.setInterval(fetchVoices, 5_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [refreshVoiceProviders]);

  useEffect(() => {
    const provider = providers[selectedProvider];
    if (Object.keys(providers).length > 0 && provider && !provider.configured) {
      const fallback = Object.entries(providers).find(
        ([key, detail]) => key !== "mock" && detail.available,
      )?.[0];
      if (fallback) setSelectedProvider(fallback);
    }
  }, [providers, selectedProvider, setSelectedProvider]);

  useEffect(() => {
    if (!voices.length) return;
    const compatible = voices.filter((voice) => {
      const detail = voiceDetails[voice];
      if (!detail || detail.legacy || detail.diagnostic) return false;
      if (detail.provider && detail.provider !== selectedProvider) return false;
      if (
        detail.requiresReference &&
        !providers[selectedProvider]?.referenceVoiceConfigured
      )
        return false;
      return true;
    });
    if (compatible.length && !compatible.includes(selectedVoice)) {
      setSelectedVoice(
        compatible.find((voice) => voiceDetails[voice]?.recommended) ||
          compatible[0],
      );
    }
  }, [
    providers,
    selectedProvider,
    selectedVoice,
    setSelectedVoice,
    voiceDetails,
    voices,
  ]);

  useEffect(
    () => () => {
      if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
    },
    [audioUrl],
  );

  useEffect(() => {
    // Poll active jobs plus cancelling ones until the truthful terminal
    // state (worker reported stopped) arrives; never infer completion locally.
    const identities = JSON.parse(pollingJobIds) as [string, string][];
    if (identities.length === 0) return undefined;

    let cancelled = false;
    let polling = false;
    const controller = new AbortController();
    const poll = async () => {
      if (cancelled || polling) return;
      polling = true;
      try {
      await Promise.all(
        identities.map(async ([bookId, jobId]) => {
          const job = useAudiobookStore.getState().jobs[bookId];
          if (!job || job.jobId !== jobId || job.notebookId !== notebookId ||
              (job.status !== "processing" && !job.workerActive)) return;
          try {
            const response = await fetch(
              `${API_BASE_URL}/audiobook/job-status/${job.jobId}`,
              {
                headers: authHeaders(),
                signal: controller.signal,
              },
            );
            if (response.status === 404) {
              if (!cancelled) clearJob(job.bookId, job.jobId);
              return;
            }
            if (!response.ok) {
              throw new Error(
                `Audiobook status check failed (${response.status})`,
              );
            }
            const data = (await response.json()) as FullBookJobStatus;
            if (cancelled || !data.status) return;
            const currentJob = useAudiobookStore.getState().jobs[job.bookId];
            if (currentJob?.jobId !== job.jobId || currentJob.notebookId !== job.notebookId) return;
            // A local pause/cancel action supersedes an already pending snapshot.
            if (currentJob.status !== job.status || currentJob.cancelling !== job.cancelling) return;

            updateJob(job.bookId, {
              status: data.status,
              renderId: data.renderId || job.renderId,
              renderStatus: data.renderStatus || job.renderStatus,
              cancelling: data.cancelling ?? job.cancelling,
              workerActive: data.workerActive ?? job.workerActive,
              phase: data.phase,
              progress: data.progress ?? job.progress,
              url: data.status === "cancelled" ? undefined : data.url || job.url,
              playbackManifestUrl:
                data.playbackManifestUrl || job.playbackManifestUrl,
              error: data.error,
              activeChapterTitle: data.activeChapterTitle,
              completedChapters: data.completedChapters,
              availableChapterCount:
                data.availableChapterCount ?? job.availableChapterCount,
              // Keep the requested scope from the initial job response when a
              // status snapshot omits this field. Falling through to the
              // source's full chapter count would mislabel selected renders.
              chapterCount: data.chapterCount ?? job.chapterCount,
              cachedChapters: data.cachedChapters,
              canPlay: data.canPlay ?? job.canPlay,
              resumed: data.resumed ?? job.resumed,
              reused: data.reused ?? job.reused,
              activeChunk: data.activeChunk,
              activeChunkCount: data.activeChunkCount,
              cachedAudioChunks: data.cachedAudioChunks,
              activeSegmentKind: data.activeSegmentKind,
              requestedStyle: data.requestedStyle || job.requestedStyle,
              style: data.style || job.style,
              literaryDirection:
                data.literaryDirection || job.literaryDirection,
              pronunciationCount:
                data.pronunciationCount ?? job.pronunciationCount,
              estimatedDurationMinutes:
                data.estimatedDurationMinutes || job.estimatedDurationMinutes,
              outputFormat: data.outputFormat || job.outputFormat,
              durationSeconds: data.durationSeconds || job.durationSeconds,
              fileSizeBytes: data.fileSizeBytes,
              startedAt: data.startedAt || job.startedAt,
              completedAt: data.completedAt,
            }, job.jobId);

            const statusChanged = data.status !== currentJob.status ||
              Boolean(data.workerActive) !== Boolean(currentJob.workerActive);
            if (!statusChanged) return;
            if (data.status === "completed") {
              toast.success(`${job.bookTitle} is ready to download`);
            } else if (data.status === "paused") {
              toast.message(
                `${job.bookTitle} paused. Completed chapters are still ready to play.`,
              );
            } else if (data.status === "failed") {
              toast.error(data.error || `Could not create ${job.bookTitle}`);
            } else if (data.status === "cancelled") {
              if (data.cancelling || data.workerActive) {
                toast.message(
                  `${job.bookTitle}: cancellation recorded, worker stopping at a safe point.`,
                );
              } else {
                toast.message(
                  `${job.bookTitle} was cancelled. Finished chapters stay playable.`,
                );
              }
            }
          } catch (error) {
            if (!cancelled) console.error("Audiobook status check failed", error);
          }
        }),
      );
      } finally {
        polling = false;
      }
    };

    poll();
    const interval = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [authHeaders, clearJob, notebookId, pollingJobIds, updateJob]);

  const updateNotebookTitleIfNeeded = (title: string) => {
    if (!currentNotebook) return;
    const normalizedCurrentTitle = formatDisplayTitle(
      currentNotebook.title,
      "Untitled notebook",
    );
    if (
      !currentNotebook.title ||
      normalizedCurrentTitle === "Untitled notebook"
    ) {
      updateNotebook({ id: notebookId, updates: { title } });
    }
  };

  const handleBookUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;

    event.target.value = "";
    await importBook(file);
  };

  const voiceSelectRef = useRef<HTMLSelectElement>(null);
  const pendingSample = useRef<{ id: string; voice: string; style: string } | null>(null);
  const canPrepareSample = audiobookRuntimeAvailable && effectiveProvider === "kokoro" && !isGenerating;
  const importBook = async (file: File, prepareSample = false) => {
    if (scanController.current) return;
    const controller = new AbortController();
    scanController.current = controller;
    setIsUploadingBook(true);
    try {
      // Review PDFs on this device first. Only an explicit Add sends the text.
      if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
        const pages: string[] = [];
        const flagged: number[] = [];
        const words: string[][] = [];
        const scores: (number | undefined)[] = [];
        const { enhancedPDFExtraction } = await import("@/lib/extraction/pdfExtractor");
        const result = await enhancedPDFExtraction(file, {
          signal: controller.signal,
          onPage: (text, review, confidence, uncertain = []) => {
            words.push(uncertain);
            scores.push(confidence);
            if (review) flagged.push(pages.length);
            pages.push(text);
          },
          onScan: (page, total) => setScanProgress(`Scanning page ${page} of ${total}`),
        });
        if (controller.signal.aborted) return;
        if (!result.success) throw new Error(result.error || "Could not read this scan.");
        setScanDraft({ file, name: file.name.replace(/\.pdf$/i, "") + ".txt", pages, words, scores, flagged, reviewPages: flagged, index: flagged[0] ?? 0 });
        return;
      }
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch(`${API_BASE_URL}/audiobook/extract`, {
        method: "POST",
        headers: authHeaders(),
        body: formData,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json();
      const title = formatDisplayTitle(
        data.title,
        formatDisplayTitle(file.name, "Imported book"),
      );

      const added = await addSourceAsync({
        notebookId,
        title,
        type: "ebook",
        content: data.content,
        metadata: {
          author: data.author,
          description: data.description,
          chapters: data.chapters,
          fileName: data.fileName,
          format: data.format,
          stats: data.stats,
          structure: data.structure,
          source: "upload",
          narrationDirection: data.narrationDirection,
          pronunciationCandidates: data.pronunciationCandidates || [],
        },
      });

      if (prepareSample && canPrepareSample && !controller.signal.aborted) {
        pendingSample.current = { id: added.id, voice: selectedVoice, style: selectedStyle };
        setCurrentBookId(added.id);
      }
      setScanDraft(null);
      updateNotebookTitleIfNeeded(title);
      toast.success(
        `Added ${title} with ${data.chapters?.length || 0} sections`,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      toast.error(error instanceof Error ? error.message : "Book upload failed");
    } finally {
      scanController.current = null;
      setScanProgress("");
      setIsUploadingBook(false);
    }
  };

  const handleGutenbergImport = async () => {
    const id = gutenbergId.trim();
    if (!id) return;

    setIsImporting(true);
    try {
      const response = await fetch(
        `${API_BASE_URL}/audiobook/import-gutenberg`,
        {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ bookId: id }),
        },
      );
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json();
      const title = formatDisplayTitle(data.title, "Imported book");

      await addSourceAsync({
        notebookId,
        title,
        type: "ebook",
        content: data.content,
        metadata: {
          author: data.author,
          description: data.description,
          chapters: data.chapters,
          fileName: data.fileName,
          format: data.format,
          stats: data.stats,
          structure: data.structure,
          gutenbergId: data.gutenbergId,
          source: "gutenberg",
          narrationDirection: data.narrationDirection,
          pronunciationCandidates: data.pronunciationCandidates || [],
        },
      });

      setGutenbergId("");
      updateNotebookTitleIfNeeded(title);
      toast.success(`Added ${title}`);
    } catch (error) {
      console.error("Gutenberg import failed", error);
      toast.error("Could not import that Gutenberg book");
    } finally {
      setIsImporting(false);
    }
  };

  const warmExpressiveEngine = async () => {
    setIsWarmingExpressive(true);
    try {
      const response = await fetch(
        `${API_BASE_URL}/audiobook/providers/chatterbox/warmup`,
        {
          method: "POST",
          headers: authHeaders(),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          data.error || "Could not warm up the expressive narrator",
        );
      setSelectedProvider("chatterbox");
      toast.success("Expressive narrator is warming up in the background");
      await refreshVoiceProviders();
    } catch (error) {
      console.error("Chatterbox warmup failed", error);
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not warm up the expressive narrator",
      );
    } finally {
      setIsWarmingExpressive(false);
    }
  };

  const [sampleInfo, setSampleInfo] = useState<{ url: string; details: string } | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const stopPreview = useCallback(() => {
    if (!previewController.current) return;
    previewController.current.abort();
    previewController.current = null;
    setGenerating(false);
  }, [setGenerating]);

  useEffect(() => stopPreview, [stopPreview, selectedBook?.id, selectedVoice, selectedStyle, effectiveProvider]);

  const generateChapterPreview = async (
    book: AudiobookSource,
    chapter: ChapterMeta,
  ) => {
    const metadata = parseMetadata(book.metadata);
    const fileName = metadata.fileName || book.title || "book.epub";
    const pronunciations = pronunciationsByBook[book.id] || [];
    stopPreview();
    const controller = new AbortController();
    previewController.current = controller;
    const started = Date.now();
    setElapsedSeconds(0);
    const timer = window.setInterval(() => setElapsedSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    const timeout = window.setTimeout(() => {
      if (previewController.current !== controller) return;
      stopPreview();
      toast.error("Sample timed out. Try again when your voice is ready.");
    }, 300000);
    setGenerating(true);
    setCurrentBookId(book.id);
    setCurrentChapterId(chapter.id);
    try {
      const response = await fetch(`${API_BASE_URL}/audiobook/preview`, {
        signal: controller.signal,
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({
          fileName,
          chapterId: chapter.id,
          voice: selectedVoice,
          style: selectedStyle,
          provider: effectiveProvider,
          pronunciations,
        }),
      });
      if (!response.ok) {
        if (controller.signal.aborted) return;
        toast.error(response.status === 429
          ? "Sample generation is busy. Wait a moment and try again."
          : response.status === 503
          ? "The narrator is temporarily unavailable. Try again shortly."
          : "Could not create the sample. Check your voice settings and try again.");
        return;
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const nextUrl = URL.createObjectURL(blob);
      if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
      setPlaybackMediaId(
        `audiobook-preview:${book.id}:${chapter.id}:${effectiveProvider}:${selectedVoice}:${selectedStyle}`,
      );
      setPlaybackTitle(`${formatChapterTitle(chapter.title)} - preview`);
      const style = response.headers.get("X-StudyPod-Literary-Style") || selectedStyle;
      const cache = response.headers.get("X-StudyPod-Preview");
      const details = [
        voiceDetails[selectedVoice]?.name || selectedVoice,
        literaryPresets[style]?.label || style,
        cache === "cached" ? "Reused sample" : cache === "fresh" ? "New sample" : "",
      ].filter(Boolean).join(" · ");
      setSampleInfo({ url: nextUrl, details });
      setAudioUrl(nextUrl);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Chapter preview failed", error);
      toast.error("Could not create the sample. Check your voice settings and try again.");
    } finally {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      if (previewController.current === controller) {
        previewController.current = null;
        setGenerating(false);
      }
    }
  };

  // Consume the explicit import request once the saved source and its controls are mounted.
  useEffect(() => {
    const pending = pendingSample.current;
    if (!pending || isUploadingBook) return;
    if (!canPrepareSample || selectedVoice !== pending.voice || selectedStyle !== pending.style ||
        currentBookId !== pending.id) {
      pendingSample.current = null;
      return;
    }
    if (selectedBook?.id !== pending.id) return;
    pendingSample.current = null;
    if (selectedPreviewChapter) void generateChapterPreview(selectedBook, selectedPreviewChapter);
  });

  const generateFullBook = useCallback(async (book: AudiobookSource, requestedChapterIds?: string[]): Promise<boolean> => {
    const metadata = parseMetadata(book.metadata);
    const chapters = metadata.chapters || [];
    const allNarratableChapters = chapters.filter(
      (chapter) => chapter.narratable !== false,
    );
    const requestedIds = requestedChapterIds ? new Set(requestedChapterIds) : null;
    const narratableChapters = requestedIds
      ? allNarratableChapters.filter((chapter) => requestedIds.has(chapter.id))
      : allNarratableChapters;
    if (requestedIds && narratableChapters.length !== requestedIds.size) {
      toast.error('Could not select those sections. Refresh the section list and try again.');
      return false;
    }
    const title = formatDisplayTitle(book.title, "Imported book");
    const fileName = metadata.fileName || book.title || "book.epub";
    const existingJob = useAudiobookStore.getState().jobs[book.id];
    if (existingJob?.notebookId === notebookId && existingJob.status === 'processing') {
      toast.error('An audiobook is already generating for this book. Wait for it to finish before choosing another scope.');
      return false;
    }
    if (!audiobookRuntimeAvailable || !metadata.fileName || narratableChapters.length === 0) {
      toast.error('Full narration needs the local audiobook runtime and an imported document with chapters.');
      return false;
    }
    const startKey = notebookId + ':' + book.id;
    if (pendingFullBookStarts.has(startKey)) return false;
    pendingFullBookStarts.add(startKey);

    try {
      const response = await fetch(`${API_BASE_URL}/audiobook/generate-full`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({
          fileName,
          voice: selectedVoice,
          style: selectedStyle,
          outputFormat,
          includeFraming,
          provider: effectiveProvider,
          pronunciations: pronunciationsByBook[book.id] || [],
          chapterIds: narratableChapters.map((chapter) => chapter.id),
        }),
      });
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json();
      if (typeof data.jobId !== 'string' || !data.jobId) throw new Error('No audiobook job was returned');

      const status =
        data.status === "completed" ||
        data.status === "paused" ||
        data.status === "failed" ||
        data.status === "cancelled"
          ? data.status
          : "processing";
      upsertJob({
        jobId: data.jobId,
        renderId: data.renderId,
        notebookId,
        bookId: book.id,
        bookTitle: title,
        bookFileName: fileName,
        status,
        renderStatus: data.renderStatus || status,
        phase: status === "completed" ? "completed" : "preparing",
        progress: status === "completed" ? 100 : 0,
        url: data.url,
        playbackManifestUrl: data.playbackManifestUrl,
        outputFormat: data.outputFormat || outputFormat,
        provider: effectiveProvider,
        voice: selectedVoice,
        requestedStyle: data.requestedStyle || selectedStyle,
        style: data.style || selectedStyle,
        literaryDirection:
          data.literaryDirection || metadata.narrationDirection,
        pronunciationCount:
          data.pronunciationCount ??
          (pronunciationsByBook[book.id] || []).length,
        chapterCount: narratableChapters.length,
        completedChapters:
          data.availableChapterCount ??
          (status === "completed" ? narratableChapters.length : 0),
        availableChapterCount: data.availableChapterCount || 0,
        canPlay: Boolean(data.availableChapterCount || status === "completed"),
        resumed: Boolean(data.resumed),
        reused: Boolean(data.reused),
        estimatedDurationMinutes: data.estimatedDurationMinutes,
        fileSizeBytes: data.fileSizeBytes,
        durationSeconds: data.durationSeconds,
        startedAt: new Date().toISOString(),
        completedAt:
          status === "completed" ? new Date().toISOString() : undefined,
      });
      const scopeLabel = requestedIds
        ? `${narratableChapters.length} selected section${narratableChapters.length === 1 ? '' : 's'} of ${title}`
        : title;
      toast.success(
        status === "completed"
          ? `${scopeLabel} is ready to listen to`
          : data.resumed
            ? `Resuming ${scopeLabel} from completed chapters.`
            : `Started ${scopeLabel}. Sections will appear as they finish.`,
      );
      return true;
    } catch (error) {
      console.error("Full audiobook generation failed to start", error);
      toast.error("Could not start the audiobook");
      return false;
    } finally {
      pendingFullBookStarts.delete(startKey);
    }
  }, [notebookId, audiobookRuntimeAvailable, jsonHeaders, selectedVoice, selectedStyle, outputFormat, includeFraming, effectiveProvider, pronunciationsByBook, upsertJob]);

  useEffect(() => {
    if (audioCommand?.kind !== 'audiobook' || audioCommand.phase !== 'queued' || !sources) return;
    if (audioCommand.operation === 'generate' && runtimeCapabilities === null) return;
    const command = useStudioAudioCommands.getState().claim(notebookId, 'audiobook');
    if (!command) return;
    const finish = (ok: boolean, message: string) => useStudioAudioCommands.getState().finish(notebookId, command.id, ok, message);
    if (command.operation === 'open') { finish(true, 'Audiobook Studio is open. Use its chapter player and download controls.'); return; }
    if (command.operation === 'cancel') {
      // Explicit source choice is required: exactly one selected source, and
      // only that source's job may be cancelled. A cancel request without an
      // unambiguous current source/job never touches a different book.
      const targetBook = command.sourceIds.length === 1 ? ebooks.find((item) => item.id === command.sourceIds[0]) : undefined;
      if (!targetBook) { finish(false, 'To cancel, first select exactly one imported document from this notebook. Without an unambiguous source nothing is cancelled.'); return; }
      const targetExisting = useAudiobookStore.getState().jobs[targetBook.id];
      if (!targetExisting || targetExisting.notebookId !== notebookId || targetExisting.status !== 'processing') { finish(false, 'There is no active audiobook job for the selected source to cancel.'); return; }
      const targetJobId = targetExisting.jobId;
      const targetTitle = targetExisting.bookTitle;
      void (async () => {
        try {
          const response = await fetch(`${API_BASE_URL}/audiobook/job-status/${targetJobId}/cancel`, {
            method: 'POST',
            headers: jsonHeaders(),
          });
          const raw = await response.text();
          let data = {} as FullBookJobStatus;
          try { data = JSON.parse(raw) as FullBookJobStatus; } catch { /* non-JSON error body */ }
          if (!response.ok) throw new Error(data.error || raw || `Cancel failed (${response.status})`);
          if (useAudiobookStore.getState().jobs[targetBook.id]?.jobId !== targetJobId) {
            finish(true, 'The earlier cancellation request returned. A newer audiobook job was left unchanged.');
            return;
          }
          useAudiobookStore.getState().updateJob(targetBook.id, {
            status: 'cancelled',
            phase: data.phase || 'cancelled',
            cancelling: data.cancelling,
            workerActive: data.workerActive,
            error: undefined,
            completedAt: undefined,
            url: undefined,
          }, targetJobId);
          finish(true, data.cancelling
            ? `Cancellation for "${targetTitle}" is recorded and the worker is stopping at the next safe point (not instantly). Studio keeps polling until it reports stopped; finished chapters stay playable.`
            : `Cancellation for "${targetTitle}" is recorded and the worker has stopped. Finished chapters stay playable and a retry reuses them.`);
        } catch (error) {
          finish(false, error instanceof Error && /durably|persist/i.test(error.message)
            ? 'The cancellation was NOT recorded (the server could not persist it). Nothing was cancelled; try again.'
            : 'The audiobook cancellation did not complete. No worker state was invented.');
        }
      })();
      return;
    }
    const book = command.sourceIds.length === 1 ? ebooks.find((item) => item.id === command.sourceIds[0]) ||
      (command.operation === 'generate' ? sources.find(item => item.id === command.sourceIds[0] && item.notebook_id === notebookId) as AudiobookSource | undefined : undefined) : undefined;
    if (!book) { finish(false, 'Choose one imported document from this notebook. A chat summary cannot stand in for the full book.'); return; }
    setCurrentBookId(book.id);
    const existing = useAudiobookStore.getState().jobs[book.id];
    if (command.operation === 'status') {
      finish(Boolean(existing && existing.notebookId === notebookId), existing?.notebookId === notebookId ? 'Last reported audiobook status: ' + existing.status + '. Studio is refreshing the job.' : 'No audiobook job exists for this source.');
      return;
    }
    if (command.operation === 'resume' && (!existing || existing.notebookId !== notebookId || !['paused', 'failed', 'cancelled'].includes(existing.status))) { finish(false, 'There is no paused, failed or cancelled audiobook for this source to retry.'); return; }
    if (command.operation === 'generate' && !audiobookRuntimeAvailable) {
      finish(false, runtimeCapabilities?.reason || 'Full source read-aloud is not available on this server. No audio was created. Podcast discussion is a different tool, not a substitute.');
      return;
    }
    const originalSource = sources.find(item => item.id === book.id);
    if (command.operation === 'generate' && originalSource && (!hasNarrationManifest(originalSource) || sourceMetadata(originalSource.metadata).narration)) {
      void (async () => {
        try {
          const prepared = await prepareSourceNarration({ source: originalSource, notebookId, apiBase: API_BASE_URL, headers: authHeaders() });
          const latest = currentSourcesRef.current.find(item => item.id === originalSource.id && item.notebook_id === notebookId);
          if (!latest || latest.content !== originalSource.content) throw new Error('The source changed while preparing narration. Review it and confirm again.');
          const metadata = { ...sourceMetadata(latest.metadata), narration: prepared.narration };
          await updateSourceAsync({ sourceId: latest.id, updates: { metadata } });
          const ok = await generateFullBook({ ...latest, metadata: parseMetadata(metadata) } as AudiobookSource);
          finish(ok, ok ? 'Full read-aloud requested for the selected source text. Follow its progress and download only when complete.' : 'The source was prepared, but narration did not start. Check the Studio message.');
        } catch (error) { finish(false, error instanceof Error ? error.message : 'Could not prepare source narration. No completed audio is claimed.'); }
      })();
      return;
    }
    void generateFullBook(book).then((ok) => finish(ok, ok ? 'Audio request accepted. Follow the chapter progress in chat or Studio; a full download is available only after completion.' : 'The audiobook did not start. Check the local runtime, source and Studio error message.')).catch(() => finish(false, 'The audiobook request failed. No completion is claimed.'));
  }, [audioCommand, ebooks, sources, notebookId, setCurrentBookId, generateFullBook, jsonHeaders, authHeaders, updateSourceAsync, runtimeCapabilities, audiobookRuntimeAvailable]);

  const downloadAudio = async (url: string, fileName: string) => {
    try {
      const resolvedUrl = resolveDownloadUrl(url);
      let href = resolvedUrl;
      if (!resolvedUrl.startsWith("blob:")) {
        const response = await fetch(resolvedUrl, { headers: authHeaders() });
        if (!response.ok) throw new Error(await response.text());
        href = URL.createObjectURL(await response.blob());
      }

      triggerAudiobookDownload(
        href,
        fileName,
        href.startsWith("blob:") && href !== audioUrl,
      );
    } catch (error) {
      console.error("Audiobook download failed", error);
      toast.error("Download failed");
    }
  };

  const downloadJob = (job: AudiobookJob) => {
    if (!job.url) return;
    const safeTitle = formatDisplayTitle(job.bookTitle, "audiobook")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "");
    downloadAudio(job.url, `${safeTitle || "audiobook"}.${job.outputFormat}`);
  };

  const shareJob = async (job: AudiobookJob) => {
    if (!job.url) return;
    const title = formatDisplayTitle(job.bookTitle, "Audiobook");
    const safeTitle = title
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "");
    const fileName = `${safeTitle || "audiobook"}.${job.outputFormat}`;

    try {
      const outcome = await shareAudioFile({
        url: resolveDownloadUrl(job.url),
        fileName,
        title,
        headers: authHeaders(),
      });

      if (outcome === "unsupported") {
        await downloadAudio(job.url, fileName);
        toast.success(
          "Your browser cannot share audio files directly, so StudyPod downloaded it for sharing instead.",
        );
      }
    } catch (error) {
      console.error("Audiobook share failed", error);
      toast.error("Could not share this audiobook");
    }
  };

  const cancelJob = async (job: AudiobookJob) => {
    // Never cancel a different book: the job must belong to the selected book.
    if (!selectedBook || job.bookId !== selectedBook.id) {
      toast.error("Select the book first, then cancel its own job.");
      return;
    }
    try {
      const response = await fetch(
        `${API_BASE_URL}/audiobook/job-status/${job.jobId}/cancel`,
        { method: "POST", headers: jsonHeaders() },
      );
      const raw = await response.text();
      let data = {} as FullBookJobStatus;
      try { data = JSON.parse(raw) as FullBookJobStatus; } catch { /* non-JSON error body */ }
      if (!response.ok) throw new Error(data.error || raw || `Cancel failed (${response.status})`);
      if (useAudiobookStore.getState().jobs[job.bookId]?.jobId !== job.jobId) return;
      updateJob(job.bookId, {
        status: "cancelled",
        phase: data.phase || "cancelled",
        cancelling: data.cancelling,
        workerActive: data.workerActive,
        error: undefined,
        url: undefined,
      }, job.jobId);
      toast.message(
        data.cancelling
          ? "Cancellation recorded. The worker stops at the next safe point — Studio keeps checking until it reports stopped."
          : "Audiobook cancellation recorded. Finished chapters stay playable.",
      );
    } catch (error) {
      console.error("Audiobook cancel failed", error);
      toast.error(
        error instanceof Error ? error.message : "Could not cancel this audiobook",
      );
    }
  };

  const estimatedBookMinutes = selectedBookMetadata.stats?.wordCount
    ? Math.max(1, Math.round(selectedBookMetadata.stats.wordCount / 155))
    : selectedBookJob?.estimatedDurationMinutes;

  const renderImportControls = () => (
    <div className="space-y-3">
      <input
        ref={bookUploadRef}
        type="file"
        accept=".epub,.pdf,.txt,.md,.markdown,.docx"
        onChange={handleBookUpload}
        className="hidden"
        data-testid="audiobook-book-upload"
      />
      <Button
        onClick={() => bookUploadRef.current?.click()}
        disabled={isUploadingBook}
        className="w-full"
        data-testid="audiobook-add-book"
      >
        {isUploadingBook ? <Loader2 className="animate-spin" /> : <Upload />}
        {isUploadingBook ? "Reading book…" : "Upload a book"}
      </Button>
      <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
        Use a book you own, created, licensed, or that is in the public domain.
      </p>
      <details className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-foreground">
          Import a public-domain book
        </summary>
        <div className="mt-3 flex gap-2">
          <input
            value={gutenbergId}
            onChange={(event) =>
              setGutenbergId(event.target.value.replace(/\D/g, ""))
            }
            placeholder="Gutenberg ID"
            className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
          />
          <Button
            variant="outline"
            onClick={handleGutenbergImport}
            disabled={isImporting || !gutenbergId.trim()}
          >
            {isImporting ? <Loader2 className="animate-spin" /> : <Plus />}
            Import
          </Button>
        </div>
      </details>
    </div>
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      data-testid="audiobook-workspace"
    >
      {scanProgress && (
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2 text-sm">
          <span role="status" aria-live="polite">{scanProgress}</span>
          <Button variant="ghost" size="sm" onClick={() => scanController.current?.abort()}>Cancel scan</Button>
        </div>
      )}
      <Dialog open={!!scanDraft} onOpenChange={open => { if (!open) closeScanReview(); }}>
        <DialogContent className="max-h-[95dvh] max-w-2xl gap-3 overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Review PDF text</DialogTitle>
            <DialogDescription>
              Your PDF stays here. Only Add sends text to your StudyPod server.
            </DialogDescription>
          </DialogHeader>
          {scanDraft && (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <select aria-label="Scanned page" className="max-w-full rounded-md border bg-background p-2"
                  value={scanDraft.index}
                  onChange={e => setScanDraft({ ...scanDraft, index: Number(e.target.value) })}>
                  {scanDraft.pages.map((text, i) => (
                    <option key={i} value={i}>Page {i + 1}{scanDraft.scores[i] !== undefined ? ' · ' + scanDraft.scores[i] + '% confidence' : ''}{!text.trim() ? " · Blank" : ""}{scanDraft.flagged.includes(i) ? " · Check text" : scanDraft.reviewPages.includes(i) ? " · Checked" : ""}</option>
                  ))}
                </select>
                {scanDraft.flagged.includes(scanDraft.index) && (
                  <Button variant="outline" size="sm" onClick={() => setScanDraft({
                    ...scanDraft, flagged: scanDraft.flagged.filter(i => i !== scanDraft.index),
                    index: scanDraft.flagged.find(i => i > scanDraft.index) ?? scanDraft.flagged[0],
                  })}>{scanDraft.flagged.length > 1 ? "Checked · next" : "Mark checked"}</Button>
                )}
                {scanDraft.flagged.length > 0 && !scanDraft.flagged.includes(scanDraft.index) && (
                  <Button variant="outline" size="sm" onClick={() => setScanDraft({
                    ...scanDraft, index: scanDraft.flagged.find(i => i > scanDraft.index) ?? scanDraft.flagged[0],
                  })}>Next flagged page ({scanDraft.flagged.length})</Button>
                )}
              </div>
              {scanDraft.reviewPages.length > 0 && (
                <div className="flex items-center gap-3 text-sm">
                  <span role="status">{scanDraft.reviewPages.length - scanDraft.flagged.length} of {scanDraft.reviewPages.length} flagged pages checked</span>
                  <progress aria-label="Flagged pages checked" className="h-2 w-12 flex-1 accent-indigo-700"
                    max={scanDraft.reviewPages.length} value={scanDraft.reviewPages.length - scanDraft.flagged.length} />
                </div>
              )}
              <span key={scanDraft.index} ref={wordAnnouncement} className="sr-only" role="status" />
              {scanSuggestions.length > 0 && (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Button size="sm" variant="secondary" disabled={isUploadingBook}
                    onClick={() => selectSuggestion()}>
                    Next word ({scanSuggestions.length})
                  </Button>
                  <div role="group" aria-label="Words to check" className="flex max-h-24 min-w-0 flex-wrap gap-2 overflow-y-auto p-1">
                    {scanSuggestions.map(word => (
                      <Button key={word} size="sm" variant="outline" className="max-w-full shrink-0"
                        disabled={isUploadingBook} onClick={() => selectSuggestion(word)}>
                        <span className="truncate">{word}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <ScanOriginal file={scanDraft.file} page={scanDraft.index + 1} />
              <textarea ref={scanEditor} spellCheck={false} key={scanDraft.index} aria-label="Scanned book text" placeholder="No text detected. Type missing text here or leave blank to skip."
                className="h-[22dvh] min-h-24 w-full rounded-md border bg-background p-3 leading-relaxed sm:h-[38dvh]"
                disabled={isUploadingBook} value={scanDraft.pages[scanDraft.index]}
                onChange={e => {
                  const pages = scanDraft.pages.slice();
                  pages[scanDraft.index] = e.target.value;
                  const flagged = scanDraft.reviewPages.includes(scanDraft.index) && !scanDraft.flagged.includes(scanDraft.index)
                    ? [...scanDraft.flagged, scanDraft.index].sort((a, b) => a - b)
                    : scanDraft.flagged;
                  setScanDraft({ ...scanDraft, pages, flagged, edited: true });
                }} />
              {canPrepareSample && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" disabled={isUploadingBook} checked={!!scanDraft.prepareSample}
                    onChange={event => setScanDraft({ ...scanDraft, prepareSample: event.target.checked })} />
                  Prepare a voice sample when I add this book (Kokoro)
                </label>
              )}
              <DialogFooter className="grid grid-cols-[1fr_auto] gap-2 sm:flex sm:flex-wrap sm:space-x-0">
                <Button variant="ghost" disabled={isUploadingBook || !scanDraft.pages.some(text => text.trim())}
                  onClick={() => {
                    const text = new Blob([scanDraft.pages.join("\n\n")], { type: "text/plain;charset=utf-8" });
                    triggerAudiobookDownload(URL.createObjectURL(text), scanDraft.name, true);
                  }}>Save text locally</Button>
                <Button variant="outline" disabled={isUploadingBook} onClick={closeScanReview}>Cancel</Button>
                <Button className="col-span-2" disabled={isUploadingBook || scanDraft.flagged.length > 0 || !scanDraft.pages.some(text => text.trim())}
                  onClick={() => importBook(new File([scanDraft.pages.join("\n\n")], scanDraft.name, { type: "text/plain" }), !!scanDraft.prepareSample)}>
                  {isUploadingBook ? "Adding…"
                    : !scanDraft.pages.some(text => text.trim()) ? "Enter text to add book"
                    : !scanDraft.flagged.length ? "Add reviewed book"
                    : `Check ${scanDraft.flagged.length} more ${scanDraft.flagged.length === 1 ? "page" : "pages"} to add`}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <div className="flex h-[65px] shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          {onClose && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Back to Studio"
            >
              <ArrowLeft />
            </Button>
          )}
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Headphones className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">Audiobook</h2>
            <p className="truncate text-[11px] text-muted-foreground">
              Turn a book into chaptered, downloadable audio
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {runtimeCapabilities?.localBeta && (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
              Local beta
            </span>
          )}
          {audiobookRuntimeAvailable && ebooks.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => bookUploadRef.current?.click()}
              disabled={isUploadingBook}
            >
              {isUploadingBook ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Plus />
              )}
              Add book
            </Button>
          )}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-5 p-4 pb-10">
          {audiobookRuntimeAvailable && (
            <div className="grid grid-cols-4 overflow-hidden rounded-xl border border-border bg-card text-center text-[11px]">
              {[
                ["1", "Book"],
                ["2", "Direction"],
                ["3", "Preview"],
                ["4", "Create"],
              ].map(([number, label], index) => (
                <div
                  key={number}
                  className={`px-2 py-3 ${index > 0 ? "border-l border-border" : ""}`}
                >
                  <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary">
                    {number}
                  </span>
                  <span className="font-medium text-foreground">{label}</span>
                </div>
              ))}
            </div>
          )}

          {runtimeCapabilities === null ? (
            <Card className="p-6 text-center shadow-none" role="status">
              Checking audiobook availability…
            </Card>
          ) : !audiobookRuntimeAvailable ? (
            <Card
              className="border-amber-200 bg-amber-50/70 p-6 text-center shadow-none dark:border-amber-900/70 dark:bg-amber-950/20"
              data-testid="audiobook-local-beta"
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                <Headphones className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold">
                {runtimeCapabilities.localBeta ? "Audiobook is a local beta" : "Audiobook unavailable"}
              </h3>
              {runtimeCapabilities.localBeta && (<p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
                Audiobook creation is in local beta. Keep StudyPod open while it
                reads your book; finished audio stays available here.
              </p>)}
              <p className="mx-auto mt-3 max-w-md rounded-lg border border-amber-200 bg-background/70 px-3 py-2 text-xs leading-5 text-muted-foreground dark:border-amber-900/70">
                {runtimeCapabilities?.reason ||
                  "This StudyPod setup does not support full-book narration."}
              </p>
            </Card>
          ) : ebooks.length === 0 ? (
            <Card className="border-dashed p-6 text-center shadow-none">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                <Library className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold">
                Add your first book
              </h3>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
                StudyPod finds the sections first so you can review them before
                narration begins.
              </p>
              <div className="mx-auto mt-5 max-w-sm text-left">
                {renderImportControls()}
              </div>
            </Card>
          ) : (
            <>
              <input
                ref={bookUploadRef}
                type="file"
                accept=".epub,.pdf,.txt,.md,.markdown,.docx"
                onChange={handleBookUpload}
                className="hidden"
                data-testid="audiobook-book-upload"
              />

              {ebooks.length > 1 && (
                <label className="block space-y-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    Book
                  </span>
                  <select
                    value={selectedBook?.id || ""}
                    onChange={(event) => setCurrentBookId(event.target.value)}
                    className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring"
                  >
                    {ebooks.map((book) => (
                      <option key={book.id} value={book.id}>
                        {formatDisplayTitle(book.title, "Imported book")}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {selectedBook && (
                <Card className="overflow-hidden shadow-sm">
                  <div className="flex items-start gap-3 border-b border-border p-4">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <BookOpen className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-base font-semibold leading-6">
                        {selectedBookTitle}
                      </h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatDisplayTitle(
                          selectedBookMetadata.author,
                          "Unknown author",
                        )}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span>
                          {selectedBookMetadata.chapters?.length || 0} sections
                        </span>
                        {selectedBookMetadata.stats?.pageCount ? (
                          <span>
                            {selectedBookMetadata.stats.pageCount} pages
                          </span>
                        ) : null}
                        {formatListeningTime(estimatedBookMinutes) ? (
                          <span>
                            about {formatListeningTime(estimatedBookMinutes)}{" "}
                            listening
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  {selectedBookMetadata.description && (
                    <p className="line-clamp-3 px-4 py-3 text-xs leading-5 text-muted-foreground">
                      {selectedBookMetadata.description}
                    </p>
                  )}
                </Card>
              )}

              {selectedBook && (
                <AudiobookDirectionPanel
                  direction={selectedBookMetadata.narrationDirection}
                  presets={literaryPresets}
                  selectedStyle={selectedStyle}
                  onStyleChange={setSelectedStyle}
                  providers={providers}
                  selectedProvider={selectedProvider}
                  onProviderChange={setSelectedProvider}
                  voices={selectableVoices}
                  voiceDetails={voiceDetails}
                  selectedVoice={selectedVoice}
                  voiceSelectRef={voiceSelectRef}
                  onVoiceChange={setSelectedVoice}
                  pronunciationCandidates={
                    selectedBookMetadata.pronunciationCandidates || []
                  }
                  pronunciations={selectedBookPronunciations}
                  onPronunciationsChange={(entries) =>
                    setPronunciations(selectedBook.id, entries)
                  }
                  onPreview={() =>
                    selectedPreviewChapter &&
                    generateChapterPreview(selectedBook, selectedPreviewChapter)
                  }
                  onCancelPreview={stopPreview}
                  elapsedSeconds={elapsedSeconds}
                  isPreviewing={isGenerating}
                  previewLabel={
                    selectedPreviewChapter
                      ? formatChapterTitle(selectedPreviewChapter.title)
                      : undefined
                  }
                  onWarmExpressive={warmExpressiveEngine}
                  isWarmingExpressive={isWarmingExpressive}
                />
              )}

              <details className="rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                  File settings
                </summary>
                <label className="mt-3 block space-y-1.5">
                  <span className="text-[11px] text-muted-foreground">
                    Download format
                  </span>
                  <select
                    value={outputFormat}
                    onChange={(event) =>
                      setOutputFormat(
                        event.target.value as "mp3" | "m4b" | "wav",
                      )
                    }
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  >
                    <option value="mp3">MP3 — works everywhere</option>
                    <option value="m4b">M4B — audiobook file</option>
                    <option value="wav">WAV — very large</option>
                  </select>
                </label>
                <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={includeFraming}
                    onChange={(event) => setIncludeFraming(event.target.checked)}
                    className="mt-0.5"
                    data-testid="audiobook-include-framing"
                  />
                  <span>
                    <span className="block font-medium">Add a brief intro and outro</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Adds clearly separate generic framing around the selected text. Off by default.
                    </span>
                  </span>
                </label>
              </details>

              {selectedBook && (
                <Card
                  className="p-4 shadow-sm"
                  data-testid="audiobook-create-panel"
                >
                  {savedRender.loading && <p role="status" className="text-sm text-muted-foreground">Checking your saved audiobook…</p>}
                  {savedRender.error && <div role="alert" className="space-y-3"><p className="text-sm">{savedRender.error}</p><Button variant="outline" onClick={savedRender.retry}>Retry saved audiobook</Button></div>}
                  {savedRender.manifest && (
                    <div className="space-y-4" data-testid="audiobook-saved-render">
                      <h3 className="text-sm font-semibold">{savedRender.manifest.final?.ready ? "Audiobook ready" : "Saved audiobook"}</h3>
                      <p className="text-xs text-muted-foreground">{savedRender.manifest.availableChapterCount} of {savedRender.manifest.totalNarratableChapters} chapters have playable audio. Continue listening below with your saved place and bookmarks.</p>
                      {savedRender.manifest.final?.ready && savedRender.manifest.final.url && (
                        <Button className="w-full" variant="outline" onClick={() => downloadAudio(savedRender.manifest!.final!.url!, `${selectedBookTitle.replace(/[^a-zA-Z0-9-_]/g, "_") || "audiobook"}.${savedRender.manifest!.final!.format || savedRender.manifest!.outputFormat || "mp3"}`)}>
                          <Download />Download available audio ({(savedRender.manifest.final.format || savedRender.manifest.outputFormat || "mp3").toUpperCase()})
                        </Button>
                      )}
                      {!savedRender.manifest.activeJobId && <Button className="w-full" variant="ghost" onClick={() => generateFullBook(selectedBook)}><RefreshCcw />{savedRender.manifest.final?.ready ? "Create a new version" : "Resume generation"}</Button>}
                    </div>
                  )}
                  {!selectedBookJob && !savedRender.loading && !savedRender.error && !savedRender.manifest && (
                    <>
                      <div className="flex items-start gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                          <FileAudio className="h-4 w-4" />
                        </div>
                        <div>
                          <h3 className="text-sm font-semibold">
                            Create the full audiobook
                          </h3>
                          <p className="mt-1 text-xs leading-5 text-muted-foreground">
                            StudyPod narrates each section, remembers progress,
                            and creates one downloadable file.
                          </p>
                        </div>
                      </div>
                      <Button
                        className="mt-4 w-full"
                        onClick={() => generateFullBook(selectedBook)}
                        disabled={!selectedBookMetadata.chapters?.length}
                        data-testid="audiobook-create-full"
                      >
                        <Headphones />
                        Create audiobook
                      </Button>
                    </>
                  )}

                  {selectedBookJob?.status === "processing" && (
                    <div
                      className="space-y-3"
                      data-testid="audiobook-job-progress"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold">
                            Creating your audiobook
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {selectedBookJob.activeChapterTitle ||
                              selectedBookJob.phase ||
                              "Preparing sections"}
                            {selectedBookJob.activeSegmentKind
                              ? ` · ${formatDisplayTitle(selectedBookJob.activeSegmentKind, "Narration")}`
                              : ""}
                          </p>
                        </div>
                        <span className="text-sm font-semibold text-primary">
                          {selectedBookJob.progress}%
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{
                            width: `${Math.max(2, selectedBookJob.progress)}%`,
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>
                          {selectedBookJob.availableChapterCount ||
                            selectedBookJob.completedChapters ||
                            0}
                          /
                          {selectedBookJob.chapterCount ??
                            selectedBookMetadata.stats?.narratableChapterCount ??
                            selectedBookMetadata.chapters?.filter(
                              (chapter) => chapter.narratable !== false,
                            ).length ??
                            0}{" "}
                          sections ready ·{" "}
                          {formatDisplayTitle(
                            selectedBookJob.style,
                            "Faithful",
                          )}{" "}
                          direction
                        </span>
                        {selectedBookJob.activeChunkCount &&
                        selectedBookJob.activeChunkCount > 1 ? (
                          <span>
                            Passage {selectedBookJob.activeChunk || 0}/
                            {selectedBookJob.activeChunkCount}
                          </span>
                        ) : selectedBookJob.cachedChapters ? (
                          <span>
                            {selectedBookJob.cachedChapters} sections resumed
                          </span>
                        ) : null}
                      </div>
                      <p className="rounded-lg bg-muted/60 px-3 py-2 text-[11px] leading-5 text-muted-foreground">
                        The chapter player is ready when the first chapter
                        finishes. Finished chapters are saved; a retry may reuse
                        them.
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full"
                        onClick={() =>
                          selectedBookJob && void cancelJob(selectedBookJob)
                        }
                        data-testid="audiobook-cancel"
                      >
                        Cancel generation
                      </Button>
                    </div>
                  )}

                  {selectedBookJob?.status === "completed" && (
                    <div
                      className="space-y-4"
                      data-testid="audiobook-job-complete"
                    >
                      <div className="flex items-start gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
                          <CheckCircle2 className="h-4 w-4" />
                        </div>
                        <div>
                          <h3 className="text-sm font-semibold">
                            Recording ready
                          </h3>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {formatActualDuration(selectedBookJob.durationSeconds)}{selectedBookJob.activeChapterTitle ? " · " + selectedBookJob.activeChapterTitle : ""} · {selectedBookJob.outputFormat.toUpperCase()}
                            {formatFileSize(selectedBookJob.fileSizeBytes)
                              ? ` · ${formatFileSize(selectedBookJob.fileSizeBytes)}`
                              : ""}
                          </p>
                        </div>
                      </div>
                      {selectedBookJob.availableChapterCount != null && selectedBookJob.availableChapterCount > 0 && (
                        <p className="rounded-lg bg-primary/5 px-3 py-2 text-xs leading-5 text-muted-foreground">
                          {selectedBookMetadata.chapters?.length && selectedBookMetadata.chapters.length >= selectedBookJob.availableChapterCount
                            ? `This file includes ${selectedBookJob.availableChapterCount} of the book's ${selectedBookMetadata.chapters.length} sections.`
                            : `This file includes ${selectedBookJob.availableChapterCount} ${selectedBookJob.availableChapterCount === 1 ? "section" : "sections"}.`}
                        </p>
                      )}
                      <Button
                        className="w-full"
                        variant="outline"
                        onClick={() => downloadJob(selectedBookJob)}
                        disabled={!selectedBookJob.url}
                      >
                        <Download />
                        Download available audio ({selectedBookJob.outputFormat.toUpperCase()})
                      </Button>
                      <Button
                        className="w-full"
                        variant="outline"
                        onClick={() => void shareJob(selectedBookJob)}
                        disabled={!selectedBookJob.url}
                        data-testid="audiobook-share"
                      >
                        <Share2 />
                        Share available audio
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full"
                        onClick={() => clearJob(selectedBook.id)}
                      >
                        <RefreshCcw />
                        Create a new version
                      </Button>
                    </div>
                  )}

                  {(selectedBookJob?.status === "failed" ||
                    selectedBookJob?.status === "paused") && (
                    <div className="space-y-3">
                      <div>
                        <h3
                          className={`text-sm font-semibold ${
                            selectedBookJob.status === "failed"
                              ? "text-destructive"
                              : "text-foreground"
                          }`}
                        >
                          {selectedBookJob.status === "paused"
                            ? "Audiobook generation paused"
                            : "Audiobook creation stopped"}
                        </h3>
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">
                          {selectedBookJob.error ||
                            "The render did not complete, but finished chapters remain safe."}
                        </p>
                        {(selectedBookJob.availableChapterCount || 0) > 0 && (
                          <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                            {selectedBookJob.availableChapterCount} completed
                            chapters remain playable below while generation is
                            resumed.
                          </p>
                        )}
                      </div>
                      <Button
                        className="w-full"
                        onClick={() => generateFullBook(selectedBook)}
                      >
                        <RefreshCcw />
                        Resume generation
                      </Button>
                    </div>
                  )}

                  {selectedBookJob?.status === "cancelled" && (
                    <div className="space-y-3" data-testid="audiobook-job-cancelled">
                      <div>
                        <h3 className="text-sm font-semibold">
                          {selectedBookJob.cancelling || selectedBookJob.workerActive
                            ? "Cancelling audiobook generation…"
                            : "Audiobook generation cancelled"}
                        </h3>
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">
                          {selectedBookJob.cancelling || selectedBookJob.workerActive
                            ? "The cancellation is recorded and the worker is stopping at the next safe point — this is cooperative, not instant, and can take a while during encoding. Studio keeps checking until it reports stopped."
                            : "Cancellation is saved. Finished chapters remain playable below and a retry reuses them instead of starting over. Nothing cancelled will be published as complete."}
                        </p>
                        {(selectedBookJob.availableChapterCount || 0) > 0 && (
                          <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                            {selectedBookJob.availableChapterCount} completed
                            chapters remain playable while generation is
                            retried.
                          </p>
                        )}
                      </div>
                      <Button
                        className="w-full"
                        onClick={() => generateFullBook(selectedBook)}
                        disabled={Boolean(selectedBookJob.workerActive)}
                        title={
                          selectedBookJob.workerActive
                            ? "Wait until the previous execution reports stopped, then retry"
                            : undefined
                        }
                      >
                        <RefreshCcw />
                        {selectedBookJob.workerActive
                          ? "Waiting for worker to stop…"
                          : "Retry generation"}
                      </Button>
                    </div>
                  )}
                </Card>
              )}

              {selectedBook &&
                (selectedBookJob?.renderId || selectedBookJob?.playbackManifestUrl || savedRender.manifest?.renderId) && (
                  <AudiobookChapterPlayer
                    key={`${selectedBook.id}:${selectedBookJob?.renderId || selectedBookJob?.jobId || savedRender.manifest?.renderId}`}
                    notebookId={notebookId}
                    sourceId={selectedBook.id}
                    fileName={selectedBookJob?.bookFileName || savedRender.manifest?.fileName || selectedBookMetadata.fileName!}
                    renderId={selectedBookJob?.renderId || savedRender.manifest?.renderId || undefined}
                    title={selectedBookTitle}
                    playbackManifestUrl={
                      selectedBookJob?.playbackManifestUrl
                    }
                    authHeaders={authHeaders}
                    onManifestChange={setPlayerManifest}
                    onSectionOptions={selectedBookMetadata.chapters?.length ? (chapterId) => {
                      const panel = audioOptionsRef.current;
                      if (!panel) return;
                      panel.open = true;
                      const input = Array.from(panel.querySelectorAll<HTMLInputElement>("input[data-section-id]"))
                        .find(item => item.dataset.sectionId === chapterId && !item.disabled);
                      const target = input ?? panel.querySelector("summary");
                      target?.focus({ preventScroll: true });
                      target?.scrollIntoView({ block: "center" });
                    } : undefined}
                    onAudioDeleted={() => {
                      clearJob(selectedBook.id);
                      setAudioUrl(null);
                      setPlaybackMediaId(null);
                      savedRender.retry();
                    }}
                  />
                )}

              {selectedBookMetadata.chapters &&
                selectedBookMetadata.chapters.length > 0 &&
                selectedBook && (
                  <details ref={audioOptionsRef} className="group overflow-hidden rounded-xl border border-border bg-card shadow-sm">
                    <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3">
                      <div>
                        <p className="text-sm font-semibold">Sections</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          Check sections to combine them into one track.
                        </p>
                      </div>
                      <ChevronDown className="h-4 w-4 text-muted-foreground transition group-open:rotate-180" />
                    </summary>
                    <div className="max-h-72 overflow-y-auto border-t border-border p-2">
                      {selectedBookMetadata.chapters.map((chapter, index) => (
                        <div
                          key={chapter.id}
                          className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 rounded-lg p-2 hover:bg-muted has-[:checked]:bg-primary/10 max-sm:grid-cols-2"
                        >
                          <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md has-[:disabled]:cursor-default has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary max-sm:col-span-2">
                            <input
                              type="checkbox"
                              className="h-5 w-5 shrink-0 accent-primary"
                              data-section-id={chapter.id}
                              aria-label={`Select section ${index + 1} · ${formatChapterTitle(chapter.title, index)} for audio`}
                              checked={selectedChapterIds.includes(chapter.id)}
                              disabled={
                                chapter.narratable === false ||
                                selectedBookJob?.status === "processing" ||
                                Boolean(savedRender.manifest?.activeJobId)
                              }
                              onChange={(event) => {
                                const nextIds = event.target.checked
                                  ? [...selectedChapterIds, chapter.id]
                                  : selectedChapterIds.filter((id) => id !== chapter.id);
                                setChapterSelection({ bookId: selectedBook.id, chapterIds: nextIds });
                              }}
                            />
                            <span className="min-w-0 break-words text-sm font-medium text-foreground">
                              Section {index + 1} · {formatChapterTitle(chapter.title, index)}
                              {chapter.wordCount != null && chapter.wordCount > 0 && (
                                <span className="block text-xs font-normal text-muted-foreground">
                                  {chapter.wordCount} {chapter.wordCount === 1 ? "word" : "words"}
                                </span>
                              )}
                            </span>
                          </label>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="px-2 text-xs"
                            aria-label={`Preview section ${index + 1} · ${formatChapterTitle(chapter.title, index)}`}
                            onClick={() => generateChapterPreview(selectedBook, chapter)}
                            disabled={isGenerating || chapter.narratable === false}
                          >
                            {isGenerating && currentChapterId === chapter.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <span>Preview</span>
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="px-2 text-xs"
                            title={`${recordedSections.has(chapter.id) ? "Recreate" : "Create"} audio for section ${index + 1} · ${formatChapterTitle(chapter.title, index)} only`}
                            aria-label={`${recordedSections.has(chapter.id) ? "Recreate" : "Create"} audio for section ${index + 1} · ${formatChapterTitle(chapter.title, index)} only`}
                            onClick={() => {
                              const sectionTitle = formatChapterTitle(chapter.title, index);
                              if (window.confirm(`${recordedSections.has(chapter.id) ? "Recreate" : "Create"} audio for section ${index + 1} · “${sectionTitle}” only?\n\nScope: 1 section of “${selectedBookTitle}”. The full book will not be generated.`)) {
                                void generateFullBook(selectedBook, [chapter.id]);
                              }
                            }}
                            disabled={
                              !audiobookRuntimeAvailable ||
                              isGenerating ||
                              chapter.narratable === false ||
                              selectedBookJob?.status === "processing" ||
                              Boolean(savedRender.manifest?.activeJobId)
                            }
                          >
                            <span>{recordedSections.has(chapter.id) ? "Recreate" : "Create"}</span>
                          </Button>
                        </div>
                      ))}
                    </div>
                    <div className="border-t border-border p-3">
                      <p className="mb-2 text-[11px] text-muted-foreground">
                        {selectedSections.length > 0 && (
                          <span className="mb-1 block max-h-16 overflow-y-auto text-xs font-medium text-foreground">
                            Selected {selectedSections.length === 1 ? "section" : "sections"}{" "}
                            {selectedBookMetadata.chapters?.flatMap((chapter, index) =>
                              chapter.narratable !== false && selectedChapterIds.includes(chapter.id) ? [index + 1] : [],
                            ).join(", ")}
                          </span>
                        )}
                        Your existing audio stays saved.
                      </p>
                      <Button
                        type="button"
                        className="w-full"
                        variant="outline"
                        disabled={
                          selectedSections.length === 0 ||
                          !audiobookRuntimeAvailable ||
                          isGenerating ||
                          selectedBookJob?.status === "processing" ||
                          Boolean(savedRender.manifest?.activeJobId)
                        }
                        onClick={() => {
                          const titles = selectedSections.map((chapter, index) => {
                            const position = selectedBookMetadata.chapters?.indexOf(chapter) ?? index;
                            return `Section ${position + 1} · ${formatChapterTitle(chapter.title, position)}`;
                          });
                          if (window.confirm(
                            `Create audio for ${titles.length} selected section${titles.length === 1 ? "" : "s"}?\n\n${titles.join("\n")}\n\nYour existing audiobook will stay saved.`,
                          )) {
                            void generateFullBook(selectedBook, selectedSections.map((chapter) => chapter.id));
                          }
                        }}
                      >
                        <Headphones className="h-3.5 w-3.5" />
                        Create selected sections ({selectedSections.length})
                      </Button>
                    </div>
                  </details>
                )}

              <details className="rounded-xl border border-border bg-card p-3">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                  Add another book or import from Gutenberg
                </summary>
                <div className="mt-3">{renderImportControls()}</div>
              </details>
            </>
          )}

          {audioUrl && playbackMediaId && (
            <div
              className="sticky bottom-3 z-10 shadow-xl"
              data-testid="audiobook-player"
            >
              <AudioPlayer
                audioUrl={audioUrl}
                title={playbackTitle}
                onChangeVoice={sampleInfo?.url === audioUrl && selectedBook ? () => {
                  voiceSelectRef.current?.focus({ preventScroll: true });
                  voiceSelectRef.current?.scrollIntoView({ block: "center" });
                } : undefined}
                recordingDetails={sampleInfo?.url === audioUrl ? sampleInfo.details : undefined}
                notebookId={notebookId}
                mediaId={playbackMediaId}
                mediaKind="audiobook"
                allowDelete={false}
              />
            </div>
          )}

          {notebookJobs.length > 0 && !selectedBookJob && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Clock3 className="h-3.5 w-3.5" />
              Select another book to view its saved audiobook job.
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
