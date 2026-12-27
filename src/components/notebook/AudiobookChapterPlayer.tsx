import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Minus,
  Clock3,
  ListMusic,
  Loader2,
  Volume2,
  MessageCircle,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { API_BASE_URL } from "@/config/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { Input } from "@/components/ui/input";
import { formatChapterTitle, formatDisplayTitle } from "@/lib/utils/displayTitle";
import { queueAudioListeningQuestion } from "@/lib/audio/listeningQuestion";
import { getPlayableChapterPosition } from "@/lib/audio/readingContext";
import { useStore } from "zustand";
import { useAudiobookWorkspace } from "@/hooks/useAudiobookWorkspace";
import {
  adjacentPlayableAudiobookChapter,
  calculateAudiobookProgress,
  clearLocalAudiobookProgress,
  findAudiobookResumeChapter,
  loadLocalAudiobookProgress,
  mergeAudiobookListenerState,
  normalizeAudiobookListenerState,
  resolveAudiobookApiUrl,
  saveLocalAudiobookProgress,
  type AudiobookBookmark,
  type AudiobookListenerState,
  type AudiobookPlaybackChapter,
  type AudiobookPlaybackManifest,
} from "@/lib/audio/audiobookPlayback";

interface AudiobookChapterPlayerProps {
  notebookId: string;
  sourceId: string;
  fileName: string;
  renderId?: string;
  title: string;
  playbackManifestUrl?: string;
  authHeaders: () => Record<string, string>;
  onManifestChange?: (manifest: AudiobookPlaybackManifest) => void;
  onSectionOptions?: (id: string) => void;
  onAudioDeleted?: () => void;
}

type ProgressOverride = Partial<
  Pick<
    AudiobookListenerState,
    | "currentChapterId"
    | "currentTimeSeconds"
    | "chapterDurationSeconds"
    | "playbackRate"
    | "completedChapterIds"
  >
>;

const formatTime = (seconds: number) => {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
};

export const audiobookStatusLabel = (status: AudiobookPlaybackManifest["status"], available = 0, total = 0) => {
  if (status === "completed") {
    return total > 0 && available >= total
      ? `All ${total} chapters are ready`
      : available > 0
        ? `Audio available · ${available} of ${total} chapters ready`
        : "No audio available yet";
  }
  if (status === "paused") return `Generation paused · ${available} of ${total} chapters ready`;
  if (status === "failed") return `Generation stopped · ${available} of ${total} chapters ready`;
  if (status === "processing") return `Still generating · ${available} of ${total} chapters ready`;
  if (status === "pending") return "Preparing chapters";
  return "Not started";
};

export const audiobookBufferingStatus = (isBuffering: boolean, error: string | null) =>
  isBuffering && !error
    ? "Audio is buffering. Playback controls will be available as soon as it is ready."
    : null;

export const assignAudiobookAudioNode = (
  audioRef: { current: HTMLAudioElement | null },
  node: HTMLAudioElement | null,
) => {
  // React may detach and reattach callback refs during commits. Keep ref
  // ownership bookkeeping-only; media teardown belongs to explicit actions.
  audioRef.current = node;
};

export const ownsAudiobookReadingContext = (
  context: { audiobookId?: string; sourceId?: string } | null | undefined,
  owner: { audiobookId: string; sourceId: string } | null,
) => Boolean(
  context &&
  owner &&
  context.sourceId === owner.sourceId &&
  context.audiobookId === owner.audiobookId,
);

export const resolveChapterResumePosition = (args: {
  selectedChapterId: string;
  savedChapterId: string | null;
  savedPosition: number;
  activeChapterId: string | null;
  activePosition: number | null | undefined;
}) => {
  if (args.activeChapterId === args.selectedChapterId && args.activePosition != null) {
    return Math.max(0, args.activePosition);
  }
  if (args.savedChapterId === args.selectedChapterId) {
    return Math.max(0, args.savedPosition);
  }
  return 0;
};

export const resolveListeningQuestionPosition = (
  mediaPosition: number | null | undefined,
  renderedPosition: number,
  refPosition: number,
) => {
  if (Number.isFinite(mediaPosition)) return Math.max(0, mediaPosition as number);
  if (Number.isFinite(renderedPosition)) return Math.max(0, renderedPosition);
  return Number.isFinite(refPosition) ? Math.max(0, refPosition) : 0;
};

const nextNarratableChapter = (
  manifest: AudiobookPlaybackManifest,
  chapterId: string,
) => {
  const currentIndex = manifest.chapters.findIndex(
    (chapter) => chapter.id === chapterId,
  );
  if (currentIndex < 0) return null;
  return (
    manifest.chapters
      .slice(currentIndex + 1)
      .find((chapter) => chapter.narratable !== false) || null
  );
};

export function sectionPlaybackStatus(
  chapter: Pick<AudiobookPlaybackChapter, "audioUrl" | "status">,
  playing: boolean,
  listened: boolean,
  generating: boolean,
  paused = false,
) {
  if (chapter.audioUrl) {
    if (playing) return "Playing";
    if (paused) return "Paused";
    return listened ? "Finished" : "Ready";
  }
  if (chapter.status === "failed") return "Generation failed";
  if (chapter.status === "processing") return "Generating now";
  return generating ? "No audio yet" : "Not recorded";
}

export function playbackChapterLabels(chapters: readonly Pick<AudiobookPlaybackChapter, "id" | "title" | "narratable" | "wordCount">[]) {
  const labels = new Map<string, string>();
  const titles = chapters.map(chapter => formatChapterTitle(chapter.title));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const title of titles) {
    if (seen.has(title)) repeated.add(title);
    seen.add(title);
  }
  let number = 0;
  for (const chapter of chapters) {
    // Keep original book positions even for partial recordings and dividers.
    number += 1;
    const title = titles[number - 1];
    const words = chapter.wordCount;
    const detail = repeated.has(title) && words && words > 0
      ? ` (${words} ${words === 1 ? "word" : "words"})`
      : "";
    labels.set(chapter.id, `Section ${number} · ${title}${detail}`);
  }
  return labels;
}

export default function AudiobookChapterPlayer({
  notebookId,
  sourceId,
  fileName,
  renderId,
  title,
  playbackManifestUrl,
  authHeaders,
  onManifestChange,
  onSectionOptions,
  onAudioDeleted,
}: AudiobookChapterPlayerProps) {
  const { listener, store: audiobookStore } = useAudiobookWorkspace();
  const setReadingContext = useStore(audiobookStore, (state) => state.setReadingContext);
  const [manifest, setManifest] = useState<AudiobookPlaybackManifest | null>(
    null,
  );
  const [listenerState, setListenerState] = useState<AudiobookListenerState>(
    () => normalizeAudiobookListenerState(null),
  );
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(
    null,
  );
  const [audioBlobUrl, setAudioBlobUrl] = useState<string | null>(null);
  const [isLoadingManifest, setIsLoadingManifest] = useState(true);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [bookmarkBusy, setBookmarkBusy] = useState(false);
  const [waitingAfterChapterId, setWaitingAfterChapterId] = useState<
    string | null
  >(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askQuestion, setAskQuestion] = useState("");

  const [deletingAudio, setDeletingAudio] = useState(false);
  const deletedAudioRef = useRef(false);
  const deleteInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const attachAudio = useCallback((node: HTMLAudioElement | null) => {
    assignAudiobookAudioNode(audioRef, node);
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const manifestRef = useRef<AudiobookPlaybackManifest | null>(null);
  const authHeadersRef = useRef(authHeaders);
  authHeadersRef.current = authHeaders;
  const listenerStateRef = useRef(listenerState);
  const selectedChapterIdRef = useRef<string | null>(null);
  const pendingSeekRef = useRef(0);
  const autoplayAfterLoadRef = useRef(false);
  const lastLocalSaveAtRef = useRef(0);
  const lastRemoteSaveAtRef = useRef(0);
  const audioBlobUrlRef = useRef<string | null>(null);
  const audioBlobChapterIdRef = useRef<string | null>(null);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);

  const manifestEndpoint = useMemo(() => {
    if (playbackManifestUrl) {
      return resolveAudiobookApiUrl(playbackManifestUrl, API_BASE_URL);
    }
    const query = renderId
      ? `?renderId=${encodeURIComponent(renderId)}`
      : "";
    return `${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName)}/playback-manifest${query}`;
  }, [fileName, playbackManifestUrl, renderId]);

  const applyListenerState = useCallback((next: AudiobookListenerState) => {
    listenerStateRef.current = next;
    setListenerState(next);
  }, []);

  const applySelectedChapterId = useCallback((chapterId: string | null) => {
    selectedChapterIdRef.current = chapterId;
    setSelectedChapterId(chapterId);
  }, []);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  const fetchManifest = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoadingManifest(true);
      try {
        const response = await fetch(manifestEndpoint, {
          headers: authHeadersRef.current(),
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error(
            response.status === 404
              ? "The chapter manifest is not ready yet."
              : `Could not load chapter playback (${response.status}).`,
          );
        }
        const nextManifest =
          (await response.json()) as AudiobookPlaybackManifest;
        if (!mountedRef.current || deletedAudioRef.current) return;
        const activeRenderId = nextManifest.renderId || renderId;
        const localProgress = loadLocalAudiobookProgress(
          fileName,
          undefined,
          activeRenderId,
        );
        const clientProgress = mergeAudiobookListenerState(
          listenerStateRef.current,
          localProgress,
          activeRenderId,
        );
        const mergedProgress = mergeAudiobookListenerState(
          nextManifest.listenerState,
          clientProgress,
          activeRenderId,
        );
        mergedProgress.progressPercent = calculateAudiobookProgress(
          nextManifest,
          mergedProgress,
        );

        manifestRef.current = nextManifest;
        setManifest(nextManifest);
        applyListenerState(mergedProgress);
        saveLocalAudiobookProgress(fileName, mergedProgress);
        onManifestChange?.(nextManifest);
        setError(null);
      } catch (manifestError) {
        if (!silent) {
          setError(
            manifestError instanceof Error
              ? manifestError.message
              : "Could not load the chapter manifest.",
          );
        }
      } finally {
        if (!silent) setIsLoadingManifest(false);
      }
    }, [
      applyListenerState,
      fileName,
      manifestEndpoint,
      onManifestChange,
      renderId,
    ],
  );

  useEffect(() => {
    void fetchManifest();
  }, [fetchManifest]);

  useEffect(() => {
    const delay =
      manifest?.status === "processing" || manifest?.status === "pending"
        ? 2_500
        : manifest?.status === "paused" || manifest?.status === "failed"
          ? 5_000
          : 0;
    if (!delay) return undefined;
    const interval = window.setInterval(() => {
      void fetchManifest(true);
    }, delay);
    return () => window.clearInterval(interval);
  }, [fetchManifest, manifest?.status]);

  useEffect(() => {
    if (!manifest) return;
    const selectedChapter = manifest.chapters.find(
      (chapter) => chapter.id === selectedChapterIdRef.current,
    );
    if (selectedChapter?.audioUrl) return;

    const resumeChapter = findAudiobookResumeChapter(manifest, listenerStateRef.current);
    if (!resumeChapter) return;
    pendingSeekRef.current =
      resumeChapter.id === listenerStateRef.current.currentChapterId
        ? listenerStateRef.current.currentTimeSeconds
        : 0;
    autoplayAfterLoadRef.current = false;
    applySelectedChapterId(resumeChapter.id);
  }, [applySelectedChapterId, manifest]);

  const chapterLabels = useMemo(() => playbackChapterLabels(manifest?.chapters ?? []), [manifest]);
  const selectedChapter = useMemo(
    () =>
      manifest?.chapters.find((chapter) => chapter.id === selectedChapterId) ||
      null,
    [manifest, selectedChapterId],
  );

  const readingContextOwnerRef = useRef<{ audiobookId: string; sourceId: string } | null>(null);

  useEffect(() => {
    const clearOwnedContext = () => {
      const owner = readingContextOwnerRef.current;
      const context = audiobookStore.getState().readingContextByNotebook[notebookId];
      if (ownsAudiobookReadingContext(context, owner)) {
        setReadingContext(notebookId, null);
      }
      readingContextOwnerRef.current = null;
    };

    if (!manifest || !selectedChapter) {
      clearOwnedContext();
      return;
    }
    const playbackPosition = getPlayableChapterPosition(manifest, selectedChapter.id);
    if (!playbackPosition) {
      clearOwnedContext();
      return;
    }
    const owner = {
      audiobookId: manifest.renderId || renderId || fileName,
      sourceId,
    };
    setReadingContext(notebookId, {
      audiobookId: owner.audiobookId,
      sourceId,
      bookTitle: title,
      chapterId: selectedChapter.id,
      chapterIndex: playbackPosition.chapterIndex,
      chapterCount: playbackPosition.chapterCount,
      chapterTitle: selectedChapter.title,
      progressPercent: Math.round(listenerState.progressPercent),
      isPlaying,
    });
    readingContextOwnerRef.current = owner;
  }, [manifest, selectedChapter, notebookId, sourceId, title, renderId, fileName, listenerState.progressPercent, isPlaying, setReadingContext, audiobookStore]);

  useEffect(() => {
    const audioUrl = selectedChapter?.audioUrl;
    if (!audioUrl) {
      setAudioBlobUrl(null);
      setIsPlaying(false);
      setIsBuffering(false);
      return undefined;
    }

    const controller = new AbortController();
    const loadChapterAudio = async () => {
      setIsLoadingAudio(true);
      setIsBuffering(false);
      setError(null);
      const activeAudio = audioRef.current;
      const resumePosition = resolveChapterResumePosition({
        selectedChapterId: selectedChapter.id,
        savedChapterId: listenerStateRef.current.currentChapterId,
        savedPosition: listenerStateRef.current.currentTimeSeconds,
        activeChapterId: activeAudio?.currentSrc ? audioBlobChapterIdRef.current : null,
        activePosition: activeAudio?.currentSrc ? activeAudio.currentTime : null,
      });
      pendingSeekRef.current = resumePosition;
      setCurrentTime(resumePosition);
      setDuration(selectedChapter.durationSeconds || 0);
      try {
        const response = await fetch(
          resolveAudiobookApiUrl(audioUrl, API_BASE_URL),
          {
            headers: authHeadersRef.current(),
            signal: controller.signal,
          },
        );
        if (!response.ok) {
          throw new Error(`Could not load this chapter (${response.status}).`);
        }
        const nextBlobUrl = URL.createObjectURL(await response.blob());
        if (controller.signal.aborted || deletedAudioRef.current || !mountedRef.current) {
          URL.revokeObjectURL(nextBlobUrl);
          return;
        }
        if (audioBlobUrlRef.current) {
          URL.revokeObjectURL(audioBlobUrlRef.current);
        }
        audioBlobUrlRef.current = nextBlobUrl;
        audioBlobChapterIdRef.current = selectedChapter.id;
        setAudioBlobUrl(nextBlobUrl);
        // Blob creation does not mean the media element has buffered enough to
        // play. Keep the user informed until the browser reports canplay.
        setIsBuffering(true);
      } catch (audioError) {
        if (controller.signal.aborted) return;
        setError(
          audioError instanceof Error
            ? audioError.message
            : "Could not load this chapter.",
        );
      } finally {
        if (!controller.signal.aborted) setIsLoadingAudio(false);
      }
    };

    void loadChapterAudio();
    return () => controller.abort();
  }, [selectedChapter?.id, selectedChapter?.audioUrl, selectedChapter?.durationSeconds]);

  const persistProgress = useCallback(
    (
      overrides: ProgressOverride = {},
      options: { forceRemote?: boolean; keepalive?: boolean } = {},
    ) => {
      const currentManifest = manifestRef.current;
      const chapterId =
        overrides.currentChapterId ?? selectedChapterIdRef.current;
      if (deletedAudioRef.current || deleteInFlightRef.current || !currentManifest || !chapterId) return;

      const audio = audioRef.current;
      const now = new Date().toISOString();
      const nextState = normalizeAudiobookListenerState({
        ...listenerStateRef.current,
        ...overrides,
        renderId: currentManifest.renderId || renderId || null,
        currentChapterId: chapterId,
        currentTimeSeconds:
          overrides.currentTimeSeconds ??
          audio?.currentTime ??
          currentTimeRef.current,
        chapterDurationSeconds:
          overrides.chapterDurationSeconds ??
          audio?.duration ??
          durationRef.current,
        playbackRate:
          overrides.playbackRate ?? audio?.playbackRate ?? listenerStateRef.current.playbackRate,
        completedChapterIds:
          overrides.completedChapterIds ??
          listenerStateRef.current.completedChapterIds,
        updatedAt: now,
      });
      nextState.progressPercent = calculateAudiobookProgress(
        currentManifest,
        nextState,
      );
      applyListenerState(nextState);
      saveLocalAudiobookProgress(fileName, nextState);
      lastLocalSaveAtRef.current = Date.now();

      const shouldSaveRemotely =
        options.forceRemote ||
        Date.now() - lastRemoteSaveAtRef.current >= 5_000;
      if (!shouldSaveRemotely) return;
      lastRemoteSaveAtRef.current = Date.now();

      void fetch(
        `${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName)}/progress`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...authHeadersRef.current(),
          },
          body: JSON.stringify(nextState),
          keepalive: options.keepalive,
        },
      ).catch((saveError) => {
        console.warn("Audiobook progress sync failed", saveError);
      });
    }, [applyListenerState, fileName, renderId],
  );

  const openListeningQuestion = useCallback(() => {
    if (!selectedChapterIdRef.current) return;
    audioRef.current?.pause();
    setIsPlaying(false);
    persistProgress({}, { forceRemote: true });
    setAskOpen(true);
  }, [persistProgress]);

  const submitListeningQuestion = useCallback(() => {
    const question = askQuestion.trim();
    const currentManifest = manifestRef.current;
    const chapterId = selectedChapterIdRef.current;
    if (!listener || !question || !currentManifest || !chapterId) return;
    const chapter = currentManifest.chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    const playablePosition = getPlayableChapterPosition(currentManifest, chapter.id);
    if (!playablePosition) return;

    queueAudioListeningQuestion({
      listener,
      notebookId,
      sourceId,
      sourceTitle: formatDisplayTitle(title, currentManifest.title || "Audiobook"),
      chapterId: chapter.id,
      chapterIndex: playablePosition.chapterIndex,
      chapterTitle: formatChapterTitle(chapter.title),
      pageStart: chapter.pageStart,
      pageEnd: chapter.pageEnd,
      timeSeconds: resolveListeningQuestionPosition(
        audioRef.current?.currentTime,
        currentTime,
        currentTimeRef.current,
      ),
      durationSeconds: durationRef.current || chapter.durationSeconds || 0,
      question,
    });
    setAskQuestion("");
    setAskOpen(false);
    toast.success("Question sent to StudyPod chat");
  }, [listener, askQuestion, currentTime, notebookId, sourceId, title]);

  useEffect(() => {
    const persistBeforeLeaving = () => {
      persistProgress({}, { forceRemote: true, keepalive: true });
    };
    window.addEventListener("beforeunload", persistBeforeLeaving);
    return () => {
      window.removeEventListener("beforeunload", persistBeforeLeaving);
      persistBeforeLeaving();
      if (audioBlobUrlRef.current) {
        URL.revokeObjectURL(audioBlobUrlRef.current);
        audioBlobUrlRef.current = null;
      }
    };
  }, [persistProgress]);

  const deleteSavedAudio = async () => {
    if (deleteInFlightRef.current || !window.confirm("Delete all saved audio versions, listening place, and bookmarks for this book? Your imported source will remain.")) return;
    deleteInFlightRef.current = true;
    setDeletingAudio(true);
    try {
      const response = await fetch(`${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName)}/audio`, {
        method: "DELETE", headers: authHeadersRef.current(), credentials: "include",
      });
      if (!response.ok) throw new Error(response.status === 409
        ? "Cancel generation and wait for the worker to stop before deleting saved audio."
        : "Saved audio could not be deleted. Try again.");
      clearLocalAudiobookProgress(fileName);
      deletedAudioRef.current = true;
      if (!mountedRef.current) return;
      const audio = audioRef.current;
      audio?.pause();
      audio?.removeAttribute("src");
      audio?.load();
      if (audioBlobUrlRef.current) URL.revokeObjectURL(audioBlobUrlRef.current);
      audioBlobUrlRef.current = null;
      manifestRef.current = null;
      setAudioBlobUrl(null);
      setManifest(null);
      setIsPlaying(false);
      setReadingContext(notebookId, null);
      onAudioDeleted?.();
      toast.success("Saved audio deleted. Your source is still available.");
    } catch (error) {
      if (mountedRef.current) toast.error(error instanceof Error ? error.message : "Saved audio could not be deleted.");
    } finally {
      deleteInFlightRef.current = false;
      if (mountedRef.current) setDeletingAudio(false);
    }
  };

  const playAudio = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !audioBlobUrl) return;
    try {
      audio.playbackRate = listenerStateRef.current.playbackRate;
      await audio.play();
    } catch (playError) {
      console.error("Audiobook playback failed", playError);
      toast.error("Playback could not start");
    }
  }, [audioBlobUrl]);

  const chooseChapter = useCallback(
    (chapter: AudiobookPlaybackChapter, timeSeconds = 0, autoplay = true) => {
      if (!chapter.audioUrl) {
        toast.message("That chapter is still being generated");
        return;
      }
      setWaitingAfterChapterId(null);
      pendingSeekRef.current = Math.max(0, timeSeconds);
      autoplayAfterLoadRef.current = autoplay;

      if (chapter.id === selectedChapterIdRef.current && audioRef.current) {
        const audio = audioRef.current;
        audio.currentTime = Math.min(
          pendingSeekRef.current,
          Math.max(0, (audio.duration || chapter.durationSeconds || 0) - 0.1),
        );
        setCurrentTime(audio.currentTime);
        pendingSeekRef.current = 0;
        if (autoplay) void playAudio();
      } else {
        const previousChapterId = selectedChapterIdRef.current;
        const previousAudio = audioRef.current;
        if (previousChapterId && previousAudio) {
          persistProgress(
            {
              currentChapterId: previousChapterId,
              currentTimeSeconds: previousAudio.currentTime,
              chapterDurationSeconds: previousAudio.duration,
            },
            { forceRemote: true },
          );
          previousAudio.pause();
        }
        applySelectedChapterId(chapter.id);
      }

      persistProgress(
        {
          currentChapterId: chapter.id,
          currentTimeSeconds: Math.max(0, timeSeconds),
          chapterDurationSeconds: chapter.durationSeconds || 0,
        },
        { forceRemote: true },
      );
    }, [applySelectedChapterId, persistProgress, playAudio],
  );

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const nextDuration = Number.isFinite(audio.duration)
      ? audio.duration
      : selectedChapter?.durationSeconds || 0;
    setDuration(nextDuration);
    audio.playbackRate = listenerStateRef.current.playbackRate;
    const requestedTime = Math.min(
      pendingSeekRef.current,
      Math.max(0, nextDuration - 0.1),
    );
    if (requestedTime > 0) audio.currentTime = requestedTime;
    setCurrentTime(audio.currentTime || requestedTime);
    pendingSeekRef.current = 0;
    persistProgress(
      {
        currentTimeSeconds: audio.currentTime || requestedTime,
        chapterDurationSeconds: nextDuration,
      },
      { forceRemote: false },
    );
    if (autoplayAfterLoadRef.current) {
      autoplayAfterLoadRef.current = false;
      void playAudio();
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setCurrentTime(audio.currentTime);
    setDuration(Number.isFinite(audio.duration) ? audio.duration : duration);
    if (Date.now() - lastLocalSaveAtRef.current >= 1_000) {
      persistProgress({
        currentTimeSeconds: audio.currentTime,
        chapterDurationSeconds: audio.duration,
      });
    }
  };

  const handleEnded = () => {
    const currentManifest = manifestRef.current;
    const chapterId = selectedChapterIdRef.current;
    if (!currentManifest || !chapterId) return;
    const completedChapterIds = [
      ...new Set([
        ...listenerStateRef.current.completedChapterIds,
        chapterId,
      ]),
    ];
    persistProgress(
      {
        currentTimeSeconds: duration,
        chapterDurationSeconds: duration,
        completedChapterIds,
      },
      { forceRemote: true },
    );
    setIsPlaying(false);

    const nextChapter = nextNarratableChapter(currentManifest, chapterId);
    if (!nextChapter) return;
    if (nextChapter.audioUrl) {
      chooseChapter(nextChapter, 0, true);
    } else {
      setWaitingAfterChapterId(chapterId);
    }
  };

  useEffect(() => {
    if (!manifest || !waitingAfterChapterId) return;
    const nextChapter = nextNarratableChapter(manifest, waitingAfterChapterId);
    if (!nextChapter?.audioUrl) return;
    chooseChapter(nextChapter, 0, true);
  }, [chooseChapter, manifest, waitingAfterChapterId]);

  const togglePlayback = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void playAudio();
    else audio.pause();
  };

  const seekBy = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(
      0,
      Math.min(audio.duration || duration, audio.currentTime + seconds),
    );
    setCurrentTime(audio.currentTime);
    persistProgress(
      { currentTimeSeconds: audio.currentTime },
      { forceRemote: true },
    );
  };

  const goToAdjacentChapter = (direction: -1 | 1) => {
    const currentManifest = manifestRef.current;
    if (!currentManifest) return;
    if (direction === -1 && (audioRef.current?.currentTime || 0) > 5) {
      seekBy(-(audioRef.current?.currentTime || 0));
      return;
    }
    const chapter = adjacentPlayableAudiobookChapter(
      currentManifest,
      selectedChapterIdRef.current,
      direction,
    );
    if (chapter) chooseChapter(chapter, 0, true);
    else if (direction === 1) toast.message("The next chapter is not ready yet");
  };

  const changePlaybackRate = (nextRate: number) => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = nextRate;
    persistProgress(
      { playbackRate: nextRate },
      { forceRemote: true },
    );
  };

  const addBookmark = async () => {
    const currentManifest = manifestRef.current;
    const chapter = currentManifest?.chapters.find(
      (candidate) => candidate.id === selectedChapterIdRef.current,
    );
    if (!currentManifest || !chapter) return;
    const timeSeconds = audioRef.current?.currentTime || currentTime;
    setBookmarkBusy(true);
    try {
      const response = await fetch(
        `${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName)}/bookmarks`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeadersRef.current(),
          },
          body: JSON.stringify({
            chapterId: chapter.id,
            timeSeconds,
            label: `${formatChapterTitle(chapter.title)} · ${formatTime(timeSeconds)}`,
          }),
        },
      );
      if (!response.ok) throw new Error(await response.text());
      const data = (await response.json()) as {
        bookmarks?: AudiobookBookmark[];
      };
      const nextManifest = {
        ...currentManifest,
        bookmarks: data.bookmarks || currentManifest.bookmarks,
      };
      manifestRef.current = nextManifest;
      setManifest(nextManifest);
      toast.success("Bookmark saved");
    } catch (bookmarkError) {
      console.error("Could not save audiobook bookmark", bookmarkError);
      toast.error("Could not save the bookmark");
    } finally {
      setBookmarkBusy(false);
    }
  };

  const removeBookmark = async (bookmarkId: string) => {
    const currentManifest = manifestRef.current;
    if (!currentManifest) return;
    try {
      const response = await fetch(
        `${API_BASE_URL}/audiobook/books/${encodeURIComponent(fileName)}/bookmarks/${encodeURIComponent(bookmarkId)}`,
        {
          method: "DELETE",
          headers: authHeadersRef.current(),
        },
      );
      if (!response.ok) throw new Error(await response.text());
      const data = (await response.json()) as {
        bookmarks?: AudiobookBookmark[];
      };
      const nextManifest = {
        ...currentManifest,
        bookmarks: data.bookmarks || [],
      };
      manifestRef.current = nextManifest;
      setManifest(nextManifest);
    } catch (bookmarkError) {
      console.error("Could not remove audiobook bookmark", bookmarkError);
      toast.error("Could not remove the bookmark");
    }
  };

  const jumpToBookmark = (bookmark: AudiobookBookmark) => {
    const chapter = manifestRef.current?.chapters.find(
      (candidate) => candidate.id === bookmark.chapterId,
    );
    if (!chapter) return;
    chooseChapter(chapter, bookmark.timeSeconds, true);
  };

  const progressPercent = manifest
    ? calculateAudiobookProgress(manifest, {
        ...listenerState,
        currentChapterId: selectedChapterId,
        currentTimeSeconds: currentTime,
        chapterDurationSeconds: duration,
      })
    : 0;
  const completedChapterIds = useMemo(
    () => new Set(listenerState.completedChapterIds),
    [listenerState.completedChapterIds],
  );
  const selectedStatus = selectedChapter
    ? sectionPlaybackStatus(
        selectedChapter, isPlaying, completedChapterIds.has(selectedChapter.id),
        Boolean(manifest?.activeJobId), currentTime > 0 && currentTime < duration,
      )
    : "Waiting for audio";
  const sortedBookmarks = useMemo(
    () => [...(manifest?.bookmarks || [])].reverse(),
    [manifest?.bookmarks],
  );

  if (isLoadingManifest && !manifest) {
    return (
      <Card className="flex items-center gap-3 p-4 shadow-sm">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        <div>
          <p className="text-sm font-medium">Preparing chapter playback</p>
          <p className="text-xs text-muted-foreground">
            StudyPod is loading the durable book manifest.
          </p>
        </div>
      </Card>
    );
  }

  if (!manifest) {
    return (
      <Card className="border-amber-200 bg-amber-50/60 p-4 shadow-none dark:border-amber-900/60 dark:bg-amber-950/20">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
          <div className="min-w-0">
            <p className="text-sm font-medium">Chapter playback is not ready</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {error || "The audiobook manifest could not be loaded."}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void fetchManifest()}
            >
              Try again
            </Button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card
      className="overflow-hidden shadow-sm"
      data-testid="audiobook-chapter-player"
    >
      <div className="border-b border-border bg-muted/20 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ListMusic className="h-4 w-4 text-primary" />
              <p className="text-sm font-semibold">Chapter playback</p>
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {formatDisplayTitle(title, manifest.title || "Audiobook")}
            </p>
          </div>
          <div className="text-right text-xs text-muted-foreground">
            <p>{audiobookStatusLabel(manifest.status, manifest.availableChapterCount, manifest.totalNarratableChapters)}</p>
            <Button variant="ghost" size="sm" disabled={deletingAudio || manifest.status === "processing" || manifest.status === "pending"}
              onClick={deleteSavedAudio}>
              <Trash2 className="mr-1 h-3 w-3" />{deletingAudio ? "Deleting saved audio…" : "Delete saved audio"}
            </Button>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Audiobook listening progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
          >
            <div
              className="h-full rounded-full bg-primary transition-[width]"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="w-10 text-right text-xs font-medium text-muted-foreground">
            {progressPercent}%
          </span>
        </div>
      </div>

      <div className="space-y-4 p-4">
        <div className="rounded-xl border border-border bg-background p-4">
          <div className="flex min-h-12 items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={`text-xs font-semibold uppercase tracking-wide ${isPlaying ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`}>
                {selectedStatus === "Playing" ? "Now playing" : selectedStatus}
              </p>
              <h3 aria-live="polite" className="mt-1 break-words text-lg font-semibold leading-snug">
                {selectedChapter
                  ? chapterLabels.get(selectedChapter.id)
                  : "The first chapter will appear here when it is ready"}
              </h3>
              {selectedChapter?.pageStart ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Page {selectedChapter.pageStart}
                  {selectedChapter.pageEnd &&
                  selectedChapter.pageEnd !== selectedChapter.pageStart
                    ? `–${selectedChapter.pageEnd}`
                    : ""}
                </p>
              ) : null}
            </div>
            <select
              value={listenerState.playbackRate}
              onChange={(event) =>
                changePlaybackRate(Number(event.target.value))
              }
              className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              aria-label="Playback speed"
            >
              {[0.75, 1, 1.15, 1.25, 1.5, 1.75, 2].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </div>

          <div className="mt-4">
            <Slider
              value={[Math.min(currentTime, duration || 0)]}
              max={Math.max(1, duration || selectedChapter?.durationSeconds || 1)}
              step={0.5}
              disabled={!audioBlobUrl || isLoadingAudio}
              onValueChange={([value]) => {
                if (!audioRef.current) return;
                audioRef.current.currentTime = value;
                setCurrentTime(value);
              }}
              onValueCommit={([value]) =>
                persistProgress({ currentTimeSeconds: value }, { forceRemote: true })
              }
              aria-label="Chapter position"
            />
            <div className="mt-1.5 flex justify-between text-xs tabular-nums text-muted-foreground">
              <span>Elapsed {formatTime(currentTime)}</span>
              <span>
                Total {formatTime(duration || selectedChapter?.durationSeconds || 0)}
              </span>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-center gap-1.5 sm:gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => goToAdjacentChapter(-1)}
              disabled={!selectedChapter}
              aria-label="Previous chapter"
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => seekBy(-15)}
              disabled={!audioBlobUrl}
              aria-label="Rewind 15 seconds"
            >
              <span aria-hidden="true" className="flex flex-col items-center gap-0.5">
                <RotateCcw />
                <span className="text-xs leading-none">15s</span>
              </span>
            </Button>
            <Button
              size="icon"
              className="h-11 w-11 rounded-full"
              onClick={togglePlayback}
              disabled={!audioBlobUrl || isLoadingAudio}
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isLoadingAudio ? (
                <Loader2 className="animate-spin" />
              ) : isPlaying ? (
                <Pause className="fill-current" />
              ) : (
                <Play className="fill-current" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => seekBy(15)}
              disabled={!audioBlobUrl}
              aria-label="Forward 15 seconds"
            >
              <span aria-hidden="true" className="flex flex-col items-center gap-0.5">
                <RotateCw />
                <span className="text-xs leading-none">15s</span>
              </span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => goToAdjacentChapter(1)}
              disabled={!selectedChapter}
              aria-label="Next ready chapter"
            >
              <ChevronRight />
            </Button>
          </div>

          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void addBookmark()}
              disabled={!selectedChapter || !audioBlobUrl || bookmarkBusy}
            >
              {bookmarkBusy ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Bookmark />
              )}
              Bookmark {formatTime(currentTime)}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={openListeningQuestion}
              disabled={!selectedChapter || !audioBlobUrl}
            >
              <MessageCircle />
              Ask about this point
            </Button>
          </div>

          {askOpen && selectedChapter && (
            <form
              className="mt-3 rounded-xl border border-border bg-muted/25 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                submitListeningQuestion();
              }}
            >
              <div className="mb-2 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium">
                    Ask at {formatTime(currentTime)}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {chapterLabels.get(selectedChapter.id)}
                    {selectedChapter.pageStart
                      ? ` · Page ${selectedChapter.pageStart}${selectedChapter.pageEnd && selectedChapter.pageEnd !== selectedChapter.pageStart ? `–${selectedChapter.pageEnd}` : ""}`
                      : ""}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAskOpen(false);
                    setAskQuestion("");
                  }}
                >
                  Cancel
                </Button>
              </div>
              <div className="flex gap-2">
                <Input
                  value={askQuestion}
                  onChange={(event) => setAskQuestion(event.target.value)}
                  placeholder="What does this mean?"
                  autoFocus
                  aria-label="Question about the current audiobook point"
                />
                <Button type="submit" disabled={!askQuestion.trim()}>
                  Ask
                </Button>
              </div>
              <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
                Answers use available text from this book and point to a chapter
                or page.
              </p>
            </form>
          )}

          {waitingAfterChapterId && (
            <p className="mt-3 rounded-lg bg-primary/5 px-3 py-2 text-center text-xs leading-5 text-muted-foreground">
              The next chapter is still generating. Playback will continue
              automatically when it is ready.
            </p>
          )}
          {audiobookBufferingStatus(isBuffering, error) && (
            <p role="status" className="mt-3 rounded-lg bg-primary/5 px-3 py-2 text-center text-xs leading-5 text-muted-foreground">
              {audiobookBufferingStatus(isBuffering, error)}
            </p>
          )}
          {error && (
            <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive">
              {error}
            </p>
          )}
        </div>

        <details className="group overflow-hidden rounded-xl border border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5">
            <div className="flex items-center gap-2">
              <ListMusic className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs font-medium">Book sections</span>
            </div>
            <span className="ml-auto mr-2 text-xs tabular-nums text-muted-foreground">
              {manifest.availableChapterCount} of {manifest.totalNarratableChapters} recorded
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition group-open:rotate-180" />
          </summary>
          <div className="max-h-72 overflow-y-auto border-t border-border p-1.5">
            {manifest.chapters.map((chapter, index) => {
              const listened = completedChapterIds.has(chapter.id);
              const selected = chapter.id === selectedChapterId;
              const status = selected
                ? selectedStatus
                : sectionPlaybackStatus(chapter, false, listened, Boolean(manifest.activeJobId));
              const showOptions = !chapter.audioUrl && !manifest.activeJobId && Boolean(onSectionOptions);
              const structural = chapter.narratable === false;
              if (structural) {
                return (
                  <div
                    key={chapter.id}
                    className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {chapterLabels.get(chapter.id)}
                  </div>
                );
              }

              return (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => showOptions ? onSectionOptions?.(chapter.id) : chooseChapter(chapter, 0, true)}
                  aria-current={selected ? 'true' : undefined}
                  disabled={!chapter.audioUrl && !showOptions}
                  className={`flex w-full items-center gap-2 rounded-lg py-2 pr-2 text-left transition ${
                    selected
                      ? "bg-primary/10 text-primary ring-1 ring-inset ring-primary/40"
                      : "hover:bg-muted disabled:hover:bg-transparent"
                  } disabled:cursor-not-allowed disabled:text-muted-foreground`}
                  style={{
                    paddingLeft: `${12 + Math.max(0, chapter.level - 1) * 14}px`,
                  }}
                >
                  <span className="shrink-0">
                    {status === "Playing" ? (
                      <Volume2 className="h-4 w-4 text-primary" />
                    ) : status === "Finished" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : status === "Generating now" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    ) : status === "Generation failed" ? (
                      <AlertCircle className="h-3.5 w-3.5 text-destructive" />
                    ) : chapter.audioUrl ? (
                      <Play className="h-3.5 w-3.5" />
                    ) : (
                      <Minus className="h-3.5 w-3.5 text-muted-foreground" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">
                      Section {index + 1} · {formatChapterTitle(chapter.title)}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {showOptions && status === "Not recorded" ? <span className="font-medium text-primary">Set up recording</span> : status}
                      {!!chapter.wordCount && <> · {chapter.wordCount} {chapter.wordCount === 1 ? "word" : "words"}</>}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {chapter.audioUrl && chapter.durationSeconds > 0
                      ? formatTime(chapter.durationSeconds)
                      : showOptions && chapter.wordCount && chapter.wordCount >= 155
                        ? `≈${Math.round(chapter.wordCount / 155)} min`
                        : null}
                  </span>
                </button>
              );
            })}
          </div>
        </details>

        {sortedBookmarks.length > 0 && (
          <details className="group overflow-hidden rounded-xl border border-border">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5">
              <div className="flex items-center gap-2">
                <Bookmark className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs font-medium">
                  Bookmarks ({sortedBookmarks.length})
                </span>
              </div>
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition group-open:rotate-180" />
            </summary>
            <div className="space-y-1 border-t border-border p-1.5">
              {sortedBookmarks.map((bookmark) => {
                const chapter = manifest.chapters.find(
                  (candidate) => candidate.id === bookmark.chapterId,
                );
                return (
                  <div
                    key={bookmark.id}
                    className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-muted"
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => jumpToBookmark(bookmark)}
                    >
                      <span className="block truncate text-xs font-medium">
                        {bookmark.label}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                        <Clock3 className="h-3 w-3" />
                        {chapter
                          ? chapterLabels.get(chapter.id)
                          : "Chapter"}{" "}
                        · {formatTime(bookmark.timeSeconds)}
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0"
                      onClick={() => void removeBookmark(bookmark.id)}
                      aria-label="Delete bookmark"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </details>
        )}
      </div>

      <audio
        ref={attachAudio}
        src={audioBlobUrl || undefined}
        preload="metadata"
        className="hidden"
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onPlay={() => setIsPlaying(true)}
        onWaiting={() => setIsBuffering(true)}
        onStalled={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onPlaying={() => setIsBuffering(false)}
        onPause={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          persistProgress({}, { forceRemote: true });
        }}
        onEnded={handleEnded}
        onError={() => {
          setIsPlaying(false);
          setError("The selected chapter could not be played.");
        }}
      />
    </Card>
  );
}
