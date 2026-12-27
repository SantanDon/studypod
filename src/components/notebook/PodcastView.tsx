import { useEpisodeTransfer } from "@/hooks/useEpisodeTransfer";
import { EpisodeTransferProgress } from "./EpisodeTransferProgress";
import { useStudioAudioCommands } from '@/lib/audio/studioAudioCommands';
import React, { useState, useEffect, useCallback, useRef } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faMicrophone,
  faPlay,
  faArrowsRotate,
  faGear,
  faXmark,
  faMinimize,
  faExpand,
  faClock,
  faKeyboard,
  faPodcast,
  faSliders,
} from "@fortawesome/free-solid-svg-icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSources } from "@/hooks/useSources";
import { generatePodcastScript, type PodcastScript } from "@/lib/podcastGenerator";
import { buildPodcastEvidenceContext, DEEP_DIVE_EVIDENCE_BUDGET } from "@/lib/podcastGenerator";
import { recoverPodcastSources } from "@/lib/audio/recoverPodcastSources";
import { selectUniquePodcastSection } from "@/lib/audio/podcastEvidencePlan";
import { locateSourceQuote } from "@/lib/audio/podcastSourceQa";
import { useToast } from "@/hooks/use-toast";
import TTSProviderSettings from "./TTSProviderSettings";
import TTSSettingsDialog from "./TTSSettingsDialog";
import {
  usePodcastGenerationStore,
  usePodcastIsGenerating,
  usePodcastProgress,
  usePodcastScript,
  usePodcastAudioUrl,
  usePodcastId,
} from "@/stores/podcastGenerationStore";
import {
  getPodcastAudioConfig,
  savePodcastAudioConfig,
} from "@/lib/tts/podcastAudioGenerator";
import { KOKORO_VOICES } from "@/lib/tts/kokoroTTSProvider";
import { getStreamingPodcastProviderConfig } from "@/lib/tts/ttsService";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  getStreamingTTSGenerator,
  StreamingProgress,
  StreamingResult,
} from "@/lib/tts/streamingTTSGenerator";
import {
  AudioValidator,
  AudioValidationResult,
} from "@/lib/tts/audioValidator";
import AudioPlayer from "./AudioPlayer";
import "./PodcastView.css";
import { PodcastHistory } from "./PodcastHistory";
import { usePodcastHistory } from "@/hooks/usePodcastHistory";
import { useNotes } from "@/hooks/useNotes";
import {
  clearPlaybackCheckpoint,
  getResumableTime,
  loadPlaybackCheckpoint,
} from "@/lib/audio/playbackProgress";
import { shouldAutoRestorePodcastHistory } from "@/lib/audio/podcastHistoryRestore";
import type { PodcastSave } from '@/services/podcastApiService';
import type { Citation } from "@/types/message";
import type { Source } from "@/hooks/useSources";
import { isSourceUsableForGroundedWork } from "@/lib/sources/sourceProcessing";

let podcastPreparation: { notebookId: string; cancelled: boolean; controller: AbortController } | null = null;

const episodeTypes = [
  { value: "brief", label: "Brief", mode: "Reading", hint: "A few excerpts and a closing question." },
  { value: "standard", label: "Standard", mode: "Reading", hint: "A longer reading with numbered passages." },
  { value: "source-qa", label: "Source Q&A", mode: "Local script", hint: "Up to six questions about your sources. Review the quotes alongside the recording." },
  { value: "deep-dive", label: "Deep Dive", mode: "Discussion", hint: "Explore the evidence and its limits. Longer episodes can run 20–30 minutes." },
] as const;

const podcastReady = {
  title: "Podcast ready",
  description: "Saved to this notebook. Play or download it now.",
};

interface PodcastViewProps {
  notebookId?: string;
  onOpenSource?: (citation: Citation) => void;
}

const PodcastView: React.FC<PodcastViewProps> = ({ notebookId, onOpenSource }) => {
  const safeNotebookId = notebookId || "";
  const audioCommand = useStudioAudioCommands((state) => state.requests[safeNotebookId]);
  const { sources, isLoading: sourcesLoading, isFetching: sourcesFetching, error: sourcesError, retrySources } = useSources(safeNotebookId);
  const openRecordedSource = (source: Source, excerpt = "Full document view", lines?: ReturnType<typeof locateSourceQuote>) => {
    if (!onOpenSource || source.notebook_id !== safeNotebookId) return;
    onOpenSource({
      citation_id: lines ? 1 : -1,
      ...lines,
      source_id: source.id,
      source_title: source.title,
      source_type: source.type,
      chunk_index: 0,
      excerpt,
    });
  };
  const usableSources = React.useMemo(() => sources.filter(isSourceUsableForGroundedWork), [sources]);
  const skippedSourceCount = sources.length - usableSources.length;
  const [episodeType, setEpisodeType] = useState<(typeof episodeTypes)[number]["value"]>("standard");
  const sourceQa = episodeType === "source-qa";
  const podcastType = sourceQa ? "standard" : episodeType;
  const [podcastFormat, setPodcastFormat] = useState<"dialogue" | "solo">(
    "dialogue",
  );
  const voiceGroupId = React.useId();
  const [podcastFocus, setPodcastFocus] = useState("");
  const sourceReading = !sourceQa && podcastType !== "deep-dive";
  const episodeDescription = sourceQa
    ? "Questions are written on this device. Each answer quotes a complete passage."
    : !sourceReading
    ? "A connected AI model writes and checks the discussion."
    : podcastFocus.trim()
      ? "A connected AI model selects excerpts to read aloud."
      : podcastFormat === "dialogue"
        ? "Two voices take turns reading excerpts in source order."
        : "One voice reads excerpts in source order.";
  const sourceScopeMessage = sourcesLoading
    ? "Checking which sources are ready for audio."
    : sourcesError
      ? "Could not check source readiness. Try again when your sources load."
      : sources.length === 0
        ? "Add a source to this notebook before creating audio."
        : usableSources.length === 0
          ? "Wait for source processing before creating a new recording, or add another source."
          : `${episodeDescription}${skippedSourceCount ? ` ${skippedSourceCount} ${skippedSourceCount === 1 ? "other source is" : "other sources are"} not ready and will be skipped.` : ""}`;
  const cannotCreateAudio = sourcesLoading || Boolean(sourcesError) || usableSources.length === 0;
  const { notes } = useNotes(safeNotebookId);
  const { toast } = useToast();

  // Store state
  const isGenerating = usePodcastIsGenerating(safeNotebookId);
  const progress = usePodcastProgress(safeNotebookId);
  const script = usePodcastScript(safeNotebookId);
  // We now use the final audio URL for playback instead of the segment sequencer
  const finalAudioUrl = usePodcastAudioUrl(safeNotebookId);
  const currentPodcastId = usePodcastId(safeNotebookId);

  const {
    startGeneration,
    updateProgress,
    setAudioReady,
    setFinalAudio,
    rehydrateState,
    cancelGeneration,
  } = usePodcastGenerationStore();

  // Local state
  const [isMinimized, setIsMinimized] = useState(false);
  const [isProviderSettingsOpen, setIsProviderSettingsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [showAudioLab, setShowAudioLab] = useState(false);
  const customizeAudioRef = useRef<HTMLButtonElement>(null);
  const customizeHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!showAudioLab) return;
    const frame = requestAnimationFrame(() => {
      const heading = customizeHeadingRef.current;
      heading?.focus({ preventScroll: true });
      heading?.closest("#studypod-audio-customize")?.scrollIntoView?.({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [showAudioLab]);
  const preparationStatus = usePodcastGenerationStore(state => state.preparation);
  const isStarting = preparationStatus?.notebookId === safeNotebookId;
  const setIsStarting = useCallback((starting: boolean) => {
    usePodcastGenerationStore.setState(state => starting
      ? { preparation: { notebookId: safeNotebookId, message: 'Reading your sources…' } }
      : state.preparation?.notebookId === safeNotebookId ? { preparation: null } : state);
  }, [safeNotebookId]);
  const [audioValidation, setAudioValidation] =
    useState<AudioValidationResult | null>(null);
  const restoredAudioUrlRef = useRef<string | null>(null);
  const restoredAudioNotebookRef = useRef<string | null>(null);
  const restoredPodcastRef = useRef<string | null>(null);
  // Only a Play/Resume click may start audio. Reloads and completed recordings stay quiet.
  const requestedPlayUrl = useRef<string | null>(null);
  const takePlayRequest = useCallback((url: string) => {
    if (requestedPlayUrl.current !== url) return false;
    requestedPlayUrl.current = null;
    return true;
  }, []);
  const requestedPodcastRef = useRef<string | null>(null);
  const requestedPodcastId = new URLSearchParams(window.location.search).get("episode");

  // Customization state
  const [host1, setHost1] = useState("Alex");
  const [host2, setHost2] = useState("Sarah");
  const [host1Voice, setHost1Voice] = useState("am_onyx");
  const [host2Voice, setHost2Voice] = useState("af_nova");

  const { savePodcast, podcasts, loadAudio, scopeKey, assertCurrent } = usePodcastHistory(safeNotebookId);
  const { transfer, start: startTransfer, cancel: cancelTransfer } = useEpisodeTransfer(scopeKey);
  const dismissedTransfer = useRef<{ scope: string; id: string } | null>(null);
  const currentRecord = podcasts?.find(item => item.id === currentPodcastId);
  const episodeIds = currentRecord?.source_ids;
  const activeScript = currentRecord?.script ?? script;
  const sourceQuestions = React.useMemo(() => {
    if (activeScript?.metadata?.narrationMode !== "source-qa") return [];
    return activeScript.metadata.segmentEvidence?.filter(item => item.kind === "quotation").map(({segmentIndex, evidence}) => {
      const quote = evidence[0];
      const source = usableSources.find(item => item.id === quote?.sourceId && item.notebook_id === safeNotebookId);
      const lines = source?.content && quote ? locateSourceQuote(source.content, quote.quote) : undefined;
      return {segmentIndex, quote, source, lines};
    }) ?? [];
  }, [activeScript, usableSources, safeNotebookId]);
  const episodeLabel = episodeIds?.length === 1
    ? sources?.find(source => source.id === episodeIds[0])?.title
    : episodeIds?.length ? `${episodeIds.length} sources` : undefined;
  const playSavedEpisode = (url: string, title: string, podcastId: string) => {
    setShowAudioLab(false);
    if (restoredAudioUrlRef.current && restoredAudioUrlRef.current !== url) {
      URL.revokeObjectURL(restoredAudioUrlRef.current);
    }
    restoredAudioUrlRef.current = url;
    restoredAudioNotebookRef.current = safeNotebookId;
    restoredPodcastRef.current = podcastId;
    requestedPlayUrl.current = url;
    setFinalAudio(url, safeNotebookId, title, podcastId);
  };
  const deletedPodcastRef = useRef<string | null>(null);
  useEffect(() => {
    // AudioPlayer saves its last position during effect cleanup. Clear a deleted
    // episode after that unmount commit so it cannot regain a resume checkpoint.
    if (deletedPodcastRef.current) {
      clearPlaybackCheckpoint(deletedPodcastRef.current);
      deletedPodcastRef.current = null;
    }
  }, [currentPodcastId]);
  const handleDeletedPodcast = (podcastId: string) => {
    // A completed deletion must not reset a newer episode or notebook.
    const current = usePodcastGenerationStore.getState();
    if (current.notebookId !== safeNotebookId || current.podcastId !== podcastId) return;
    if (restoredAudioUrlRef.current) {
      URL.revokeObjectURL(restoredAudioUrlRef.current);
      restoredAudioUrlRef.current = null;
      restoredAudioNotebookRef.current = null;
    }
    restoredPodcastRef.current = null;
    if (requestedPodcastRef.current === podcastId) requestedPodcastRef.current = null;
    deletedPodcastRef.current = podcastId;
    current.reset();
  };
  const [pendingSave, setPendingSave] = useState<{
    input: PodcastSave; url: string; scope: string; isCurrent: () => boolean; error: string;
  } | null>(null);
  const [isRetryingSave, setIsRetryingSave] = useState(false);

  const retrySave = async () => {
    if (!pendingSave || pendingSave.scope !== scopeKey || isRetryingSave) return;
    setIsRetryingSave(true);
    try {
      assertCurrent();
      if (!pendingSave.isCurrent()) throw new Error('This generation is no longer active.');
      const saved = await savePodcast(pendingSave.input);
      assertCurrent();
      if (!pendingSave.isCurrent()) return;
      setFinalAudio(pendingSave.url, safeNotebookId, saved.title, saved.id);
      setPendingSave(null);
      toast(podcastReady);
    } catch (error) {
      setPendingSave(current => current === pendingSave ? { ...current, error: error instanceof Error ? error.message : 'Could not save this episode.' } : current);
    } finally {
      setIsRetryingSave(false);
    }
  };

  // Sync local voice choices with saved configuration on load
  useEffect(() => {
    const audioConfig = getPodcastAudioConfig();
    if (audioConfig.host1Voice) setHost1Voice(audioConfig.host1Voice);
    if (audioConfig.host2Voice) setHost2Voice(audioConfig.host2Voice);
  }, []);

  // Only stop playback on unmount, NOT generation
  // Generation continues in background via the singleton generator and global store
  useEffect(() => {
    return () => {
      const restoredUrl = restoredAudioUrlRef.current;
      if (restoredUrl) {
        // This view owns the restored blob URL. Do not leave a revoked URL in the
        // global player, or clear a newer episode/generation from another view.
        usePodcastGenerationStore.setState((state) =>
          state.notebookId === restoredAudioNotebookRef.current &&
          state.audioUrl === restoredUrl
            ? { audioUrl: null }
            : state,
        );
        URL.revokeObjectURL(restoredUrl);
        restoredAudioUrlRef.current = null;
        restoredAudioNotebookRef.current = null;
      }
      // Only stop active playback, not generation
      // The generator singleton keeps running in background
      const generator = getStreamingTTSGenerator();
      generator.stopPlayback(); // Stop playback only, not generation

      // Stop Web Speech playback only
      if (typeof speechSynthesis !== "undefined") {
        speechSynthesis.cancel();
      }
    };
  }, []);

  // Auto-rehydrate active sessions on mount
  useEffect(() => {
    if (safeNotebookId && !isGenerating) {
      const rehydrated = rehydrateState(safeNotebookId);
      if (rehydrated) {
        console.info("[PodcastView] Rehydrated active podcast session");
      }
    }
  }, [safeNotebookId, isGenerating, rehydrateState]);

  // An explicit dashboard link selects its owned saved episode. Otherwise reopen the
  // most recently played unfinished episode. Both paths only prepare the player.
  useEffect(() => {
    if (!safeNotebookId || isGenerating || !podcasts?.length) return;

    const requested = requestedPodcastId
      ? podcasts.find((podcast) => podcast.id === requestedPodcastId)
      : null;
    if (requestedPodcastId && !requested) return;
    if (requested && requestedPodcastRef.current === requested.id) return;
    if (!requested && !shouldAutoRestorePodcastHistory({
      hasTerminalError: progress?.phase === "error",
      hasCurrentAudio: Boolean(finalAudioUrl),
      hasAlreadyRestored: Boolean(restoredPodcastRef.current),
    })) return;

    const resumable = requested || podcasts
      .map((podcast) => {
        const checkpoint = loadPlaybackCheckpoint(podcast.id);
        return {
          podcast,
          checkpoint,
          resumeAt: checkpoint?.kind === "podcast"
            ? getResumableTime(checkpoint, podcast.duration)
            : 0,
        };
      })
      .filter((item) => item.resumeAt > 0 && item.checkpoint)
      .sort(
        (a, b) =>
          new Date(b.checkpoint!.updatedAt).getTime() -
          new Date(a.checkpoint!.updatedAt).getTime(),
      )[0]?.podcast;

    if (!resumable) return;
    if (dismissedTransfer.current?.scope === scopeKey && dismissedTransfer.current.id === resumable.id) return;
    dismissedTransfer.current = null;

    let cancelled = false;
    let loaded = false;
    if (requested) requestedPodcastRef.current = requested.id;
    restoredPodcastRef.current = resumable.id;
    const operation = startTransfer(resumable.id, "listen");
    void loadAudio(resumable, operation)
      .then((blob) => {
        if (cancelled || operation.signal.aborted || !blob) return;
        const url = URL.createObjectURL(blob);
        if (restoredAudioUrlRef.current && restoredAudioUrlRef.current !== url) {
          URL.revokeObjectURL(restoredAudioUrlRef.current);
        }
        restoredAudioUrlRef.current = url;
        restoredAudioNotebookRef.current = safeNotebookId;
        loaded = true;
        setFinalAudio(url, safeNotebookId, resumable.title, resumable.id);
      })
      .catch((error) => {
        if (cancelled || operation.signal.aborted) return;
        restoredPodcastRef.current = null;
        if (requested) requestedPodcastRef.current = null;
        if (requested) {
          toast({
            title: "Could not open saved episode",
            description: error instanceof Error ? error.message : "Try opening it from Saved episodes.",
            variant: "destructive",
          });
        } else {
          console.warn("[PodcastView] Could not restore saved episode:", error);
        }
      }).finally(operation.finish);

    return () => {
      cancelled = true;
      operation.abort();
      if (!loaded) {
        if (restoredPodcastRef.current === resumable.id) restoredPodcastRef.current = null;
        if (requested && requestedPodcastRef.current === requested.id) requestedPodcastRef.current = null;
      }
    };
  }, [finalAudioUrl, isGenerating, podcasts, safeNotebookId, setFinalAudio, loadAudio, startTransfer, scopeKey, requestedPodcastId, toast, progress?.phase]);

  // Handle progress updates
  const handleProgress = useCallback(
    (prog: StreamingProgress) => {
      updateProgress(prog);

      // Completed segments still need validation and saving before playback.
      if (prog.phase === "error") {
        toast({
          title: "Generation Failed",
          description: prog.message,
          variant: "destructive",
        });
      }
    },
    [updateProgress, toast],
  );

  // Handle audio ready - called after each segment AND at completion
  const handleAudioReady = useCallback(
    (result: StreamingResult) => {
      const started = usePodcastGenerationStore.getState();
      if (started.notebookId !== safeNotebookId || !started.isGenerating || !started.script) return;
      const ownedScript = started.script;
      const isCurrent = () => {
        const state = usePodcastGenerationStore.getState();
        return state.notebookId === safeNotebookId && state.script === ownedScript && state.isGenerating;
      };
      setAudioReady(result.audioUrls);

      // Only combine and save when generation is complete
      const generator = getStreamingTTSGenerator();
      const isComplete = !generator.isRunning();
      const isKokoro = generator.isUsingKokoro();

      console.log("[PodcastView] handleAudioReady:", {
        segmentsReady: result.segmentsReady,
        totalUrls: result.audioUrls.length,
        isComplete,
        isKokoro,
        totalDuration: result.totalDuration,
      });

      if (isComplete && result.audioUrls.length > 0) {
        if (!usePodcastGenerationStore.getState().claimFinalization(ownedScript)) return;

        // Web Speech segments are script metadata, not audio files. Keep the
        // explicit playback-only mode and never pass these URLs to persistence.
        if (!isKokoro) {
          setAudioValidation(null);
          setFinalAudio("webspeech_fallback", safeNotebookId, ownedScript.title || "Audio Overview");
          toast({
            title: "Playback only",
            description: "This episode can play with browser speech, but no downloadable audio was created. Regenerate the overview to retry audio generation.",
          });
          return;
        }

        console.log("[PodcastView] Generation complete, combining audio...");

        const audioConfig = getPodcastAudioConfig();
        const enableStudioEQ = audioConfig.enableStudioEQ !== false;

        generator
          .combineAudios(enableStudioEQ)
          .then(async (combined) => {
            if (!isCurrent()) { if (combined?.startsWith('blob:')) URL.revokeObjectURL(combined); return; }
            console.log(
              "[PodcastView] combineAudios result:",
              combined ? "success" : "null (Web Speech mode)",
              "StudioEQ:",
              enableStudioEQ,
            );

            if (combined) {
              // Fail closed before publication: this check belongs to this exact run.
              let blob: Blob;
              let duration: number;
              try {
                const response = await fetch(combined);
                if (!response.ok) throw new Error('Could not read the generated audio.');
                blob = await response.blob();
                if (!isCurrent()) { URL.revokeObjectURL(combined); return; }
                const validation = await AudioValidator.validateBlob(blob);
                if (!isCurrent()) { URL.revokeObjectURL(combined); return; }
                if (!validation.valid || !validation.hasSpeech) {
                  throw new Error(validation.issues[0] || 'Generated audio is silent or could not be decoded.');
                }
                setAudioValidation(validation);
                duration = validation.duration;
              } catch (error) {
                URL.revokeObjectURL(combined);
                if (!isCurrent()) return;
                setAudioValidation(null);
                usePodcastGenerationStore.getState().cancelGeneration();
                updateProgress({ phase: 'error', currentSegment: 0, totalSegments: ownedScript.segments.length, percentage: 0, message: 'Generated audio failed its signal check. Retry from Studio.', canPlay: false });
                toast({
                  title: 'Audio check failed',
                  description: `${error instanceof Error ? error.message : 'Could not check the generated audio.'} Retry from Studio; if it happens again, try another voice.`,
                  variant: 'destructive',
                });
                return;
              }

              const scriptTitle = ownedScript.title || "Audio Overview";
              const saveInput: PodcastSave = {
                id: crypto.randomUUID(), title: scriptTitle, blob,
                duration, script: ownedScript,
                sourceIds: usePodcastGenerationStore.getState().sourceIds,
              };
              try {
                if (!isCurrent()) { URL.revokeObjectURL(combined); return; }
                assertCurrent();
                if (blob.size > 1000 && blob.type.startsWith("audio/") && saveInput.sourceIds.length) {
                  const savedPodcast = await savePodcast(saveInput);
                  assertCurrent();
                  if (!isCurrent()) { URL.revokeObjectURL(combined); return; }
                  setFinalAudio(
                    combined,
                    safeNotebookId,
                    scriptTitle,
                    savedPodcast.id,
                  );
                  setPendingSave(null);
                  toast(podcastReady);
                } else {
                  throw new Error('The generated episode is missing valid audio or source information.');
                }
              } catch (e) {
                if (!isCurrent()) { URL.revokeObjectURL(combined); return; }
                setPendingSave({ input: saveInput, url: combined, scope: scopeKey, isCurrent,
                  error: e instanceof Error ? e.message : 'Could not save this episode.' });
                toast({
                  title: "Episode needs saving",
                  description: "Your audio is ready in this page. Retry saving before closing it.",
                  variant: "destructive",
                });
              }
            } else {
              throw new Error('No audio file was produced for validation.');
            }
          })
          .catch((err) => {
            if (!isCurrent()) return;
            console.error("[PodcastView] combineAudios error:", err);
            // Reset generating state to prevent UI freeze
            usePodcastGenerationStore.getState().cancelGeneration();
            toast({
              title: "Audio Compilation Failed",
              description:
                "Could not combine the generated audio segments. Please try again.",
              variant: "destructive",
            });
          });
      }
    },
    [safeNotebookId, setAudioReady, setFinalAudio, updateProgress, savePodcast, toast, scopeKey, assertCurrent],
  );

  // A Vite HMR remount can detach the view that owns the generator callback.
  // Reconcile a completed live run from the singleton's retained audio handles.
  useEffect(() => {
    const state = usePodcastGenerationStore.getState();
    if (state.notebookId !== safeNotebookId || !state.isGenerating || state.progress?.phase !== "complete") return;
    const generator = getStreamingTTSGenerator();
    if (generator.isRunning() || !generator.isUsingKokoro()) return;
    const generated = generator.getGeneratedSegments();
    if (!generated.length || !generated.every((segment) => segment.blob?.size)) return;
    handleAudioReady({
      audioUrls: generated.map((segment) => segment.url),
      totalDuration: generated.reduce((total, segment) => total + segment.duration, 0),
      segmentsReady: generated.length,
    });
  }, [safeNotebookId, progress?.phase, isGenerating, handleAudioReady]);

  // Generate podcast
  const startRecording = useCallback((generatedScript: PodcastScript, recording: {
    host1Name: string; host2Name: string; type: "brief" | "standard" | "deep-dive";
    format: "solo" | "dialogue"; sourceIds: string[];
  }) => {
      const providerConfig = getStreamingPodcastProviderConfig();
      startGeneration(safeNotebookId, generatedScript, {
        host1Name: recording.host1Name,
        host2Name: recording.host2Name,
        type: recording.type,
        format: recording.format,
        sourceIds: recording.sourceIds,
      });
      setAudioValidation(null);

      setIsStarting(false);
      setShowAudioLab(false);

      const audioConfig = getPodcastAudioConfig();
      // Build the speaker-to-voice map from the generated script segments
      const speakerVoiceMap: Record<string, string> = {};
      const seenSpeakers = new Set<string>();
      for (const seg of generatedScript.segments) {
        if (!seenSpeakers.has(seg.speaker)) {
          seenSpeakers.add(seg.speaker);
          speakerVoiceMap[seg.speaker] =
            seg.speaker === recording.host1Name
              ? audioConfig.host1Voice
              : audioConfig.host2Voice;
        }
      }

      const generator = getStreamingTTSGenerator();
      const isCurrent = () => {
        const state = usePodcastGenerationStore.getState();
        return state.notebookId === safeNotebookId && state.script === generatedScript && state.isGenerating;
      };
      void generator.startStreaming(
        generatedScript,
        {
          ...providerConfig,
          speed: audioConfig.speed,
          host1Voice: audioConfig.host1Voice,
          host2Voice: audioConfig.host2Voice,
          pauseBetweenSegments: audioConfig.pauseBetweenSegments,
          speakerVoiceMap,
        },
        (next) => { if (isCurrent()) handleProgress(next); },
        (next) => { if (isCurrent()) handleAudioReady(next); },
      ).catch((error) => {
        if (!isCurrent()) return;
        console.error("Podcast audio generation failed:", error);
        updateProgress({ phase: 'error', currentSegment: 0, totalSegments: generatedScript.segments.length, percentage: 0, message: 'Podcast audio generation failed', canPlay: false, usingKokoro: false });
        toast({ title: 'Audio generation failed', description: 'Your prepared script is kept. You can restart recording without rewriting it.', variant: 'destructive' });
      });
  }, [safeNotebookId, startGeneration, setIsStarting, handleProgress, handleAudioReady, updateProgress, toast]);

  const handleRestartRecording = useCallback(() => {
    const state = usePodcastGenerationStore.getState();
    if (podcastPreparation || state.isGenerating || getStreamingTTSGenerator().isRunning()) return;
    if (state.notebookId !== safeNotebookId || !state.script?.segments.length || !state.sourceIds.length) return;
    try {
      startRecording(state.script, {
        host1Name: state.host1Name, host2Name: state.host2Name,
        type: state.podcastType, format: state.podcastFormat, sourceIds: state.sourceIds,
      });
    } catch (error) {
      toast({ title: 'Recording could not start', description: error instanceof Error ? error.message : 'Check your audio settings and try again.', variant: 'destructive' });
    }
  }, [safeNotebookId, startRecording, toast]);

  const handleGenerate = useCallback(async (options?: { sourceIds?: string[]; focus?: string }): Promise<boolean> => {
    if (!safeNotebookId || podcastPreparation || usePodcastGenerationStore.getState().isGenerating || getStreamingTTSGenerator().isRunning()) {
      toast({ title: 'Audio is already preparing or generating', description: 'Finish or cancel the current podcast first.' });
      return false;
    }
    const generationSources = options?.sourceIds ? usableSources.filter((source) => options.sourceIds?.includes(source.id)) : usableSources;
    if (options?.sourceIds && (options.sourceIds.length === 0 || generationSources.length !== new Set(options.sourceIds).size)) {
      toast({ title: 'Source selection changed', description: 'Choose ready sources from this notebook again.', variant: 'destructive' });
      return false;
    }
    const generationFocus = options?.focus ?? (sourceQa ? "" : podcastFocus);
    // A requested chapter may exist in a source that has not finished processing.
    // Do not silently turn that request into an overview of another ready source.
    const focusSources = options?.sourceIds ? sources.filter((source) => options.sourceIds?.includes(source.id)) : sources;
    const matchingFocusSources = generationFocus.trim()
      ? focusSources.filter((source) => selectUniquePodcastSection(source.content || "", generationFocus))
      : [];
    if (matchingFocusSources.length > 0 && !matchingFocusSources.some((source) => generationSources.some((ready) => ready.id === source.id))) {
      toast({
        title: 'Requested section is not ready',
        description: `The source containing this section (${matchingFocusSources.map((source) => source.title).join(', ')}) is not ready for audio. Finish source processing, then try again.`,
        variant: 'destructive',
      });
      return false;
    }
    if (generationSources.length === 0) {
      toast({
        title: "No ready sources",
        description: "Add a source or wait for processing to finish before generating audio.",
        variant: "destructive",
      });
      return false;
    }

    const preparation = { notebookId: safeNotebookId, cancelled: false, controller: new AbortController() };
    podcastPreparation = preparation;
    setIsStarting(true);
    usePodcastGenerationStore.setState((state) =>
      state.notebookId === safeNotebookId && !state.isGenerating && state.progress?.phase === "error"
        ? { progress: null }
        : state,
    );
    const persistPreparationError = (message: string) => {
      if (preparation.cancelled || podcastPreparation !== preparation) return;
      usePodcastGenerationStore.setState((state) => {
        // A cancelled preparation may have been replaced by a newer run while an
        // asynchronous source/script step was settling. Never overwrite that run.
        if (state.isGenerating || (state.notebookId && state.notebookId !== safeNotebookId)) return state;
        return {
          notebookId: safeNotebookId,
          isGenerating: false,
          progress: {
            phase: "error",
            currentSegment: 0,
            totalSegments: 0,
            percentage: 0,
            message,
            canPlay: false,
          },
        };
      });
    };
    toast({
      title: "Preparing your audio",
      description: "Selecting passages from your sources…",
    });

    try {
      // The active podcast path is the streaming generator. Honor the saved
      // provider when it supports streaming, and fail clearly for configured
      // providers this path cannot currently run instead of changing voices.
      getStreamingPodcastProviderConfig();
      savePodcastAudioConfig({
        host1Voice,
        host2Voice,
      });

      const getGenderOfVoice = (voiceId: string): "male" | "female" => {
        const voice = KOKORO_VOICES[voiceId as keyof typeof KOKORO_VOICES];
        return (voice?.gender as "male" | "female") || "female";
      };

      const preparedSources = await recoverPodcastSources(generationSources);
      if (preparation.cancelled) return false;
      const combinedContent = buildPodcastEvidenceContext(preparedSources, {
        focus: generationFocus,
        maxChars: podcastType === "deep-dive" ? DEEP_DIVE_EVIDENCE_BUDGET : 12000,
      });

      const combinedNotes = [
        generationFocus.trim()
          ? `USER-SELECTED EPISODE FOCUS: ${generationFocus.trim()}`
          : "",
        ...(options?.sourceIds ? [] : notes || []).map((n) => n.content),
      ]
        .filter(Boolean)
        .join("\n\n")
        .substring(0, 3000);

      if (combinedContent.length < 100) {
        setIsStarting(false);
        persistPreparationError("Your sources don't have enough text content.");
        toast({
          title: "Not enough content",
          description: "Your sources don't have enough text content.",
          variant: "destructive",
        });
        return false;
      }

      const generatedScript = await generatePodcastScript(combinedContent, {
        selection: sourceQa ? "source-qa" : podcastType === "deep-dive" || generationFocus.trim() ? "model" : "source-order",
        userNotes: sourceQa ? undefined : combinedNotes,
        host1Name: host1,
        host2Name: host2,
        host1Gender: getGenderOfVoice(host1Voice),
        host2Gender: getGenderOfVoice(host2Voice),
        type: podcastType,
        format: podcastFormat,
        signal: preparation.controller.signal,
        onProgress: ({phase, section, totalSections}) => {
          if (preparation.cancelled || podcastPreparation !== preparation) return;
          const action = {drafting: 'Explaining', reviewing: 'Checking facts and coverage for', revising: 'Improving'}[phase];
          usePodcastGenerationStore.setState({preparation: {
            notebookId: safeNotebookId, section, totalSections,
            message: `${action} section ${section} of ${totalSections}`,
          }});
        },
      });

      if (preparation.cancelled) return false;
      if (!generatedScript.segments?.length) throw new Error('The podcast script has no spoken segments');
      // Inject our custom names and metadata into the script before starting
      generatedScript.metadata = {
        ...generatedScript.metadata,
        host1Name: host1,
        host2Name: host2,
        type: podcastType,
        format: podcastFormat,
      };

      const evidenceSourceIds = generatedScript.metadata.evidenceSourceIds;
      // Older saved/mock scripts have no origin metadata. Preserve their exact
      // section scope, while new scripts attribute only passages actually used.
      const focusedSources = evidenceSourceIds === undefined
        ? preparedSources.filter(source => selectUniquePodcastSection(source.content || '', generationFocus))
        : [];
      const savedSourceIds = evidenceSourceIds !== undefined
        ? preparedSources.filter(source => evidenceSourceIds.includes(source.id)).map(source => source.id)
        : (focusedSources.length ? focusedSources : preparedSources).map(source => source.id);

      startRecording(generatedScript, {
        host1Name: host1, host2Name: host2, type: podcastType, format: podcastFormat, sourceIds: savedSourceIds,
      });
      return true;
    } catch (error) {
      if (preparation.cancelled || preparation.controller.signal.aborted) return false;
      console.error("Generation failed:", error);
      setIsStarting(false);
      persistPreparationError(error instanceof Error ? error.message : "An error occurred");
      toast({
        title: "Generation Failed",
        description: "We couldn't prepare the episode. Check your sources and try again.",
        variant: "destructive",
      });
      return false;
    } finally {
      setIsStarting(false);
      if (podcastPreparation === preparation) podcastPreparation = null;
    }
  }, [safeNotebookId, toast, sources, usableSources, podcastFocus, sourceQa, host1Voice, host2Voice, notes, host1, host2, podcastType, podcastFormat, setIsStarting, startRecording]);

  const handleCancel = useCallback(() => {
    if (podcastPreparation?.notebookId === safeNotebookId) {
      podcastPreparation.cancelled = true;
      podcastPreparation.controller.abort();
    }
    setIsStarting(false);
    if (usePodcastGenerationStore.getState().notebookId === safeNotebookId) cancelGeneration();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    toast({ title: "Cancelled", description: "Generation was cancelled" });
  }, [safeNotebookId, cancelGeneration, toast, setIsStarting]);

  useEffect(() => {
    if (audioCommand?.kind !== 'podcast' || audioCommand.phase !== 'queued' || !sources) return;
    const command = useStudioAudioCommands.getState().claim(safeNotebookId, 'podcast');
    if (!command) return;
    const finish = (ok: boolean, message: string) => useStudioAudioCommands.getState().finish(safeNotebookId, command.id, ok, message);
    setIsMinimized(false);
    if (command.operation === 'open') { finish(true, 'Podcast Studio is open with its playback and download controls.'); return; }
    const current = usePodcastGenerationStore.getState();
    const belongsHere = current.notebookId === safeNotebookId;
    if (command.operation === 'status') { finish(belongsHere, belongsHere ? current.progress?.message || (current.audioUrl ? 'Podcast playback is available in Studio.' : 'No active podcast generation.') : 'There is no podcast job in this notebook.'); return; }
    if (command.operation === 'cancel') {
      if (podcastPreparation?.notebookId !== safeNotebookId && !(belongsHere && current.isGenerating)) { finish(false, 'There is no active podcast in this notebook to cancel.'); return; }
      handleCancel(); finish(true, 'Podcast generation was cancelled. No completed download is claimed.'); return;
    }
    if (command.operation === 'resume') { finish(false, 'Browser podcast generation cannot resume across a page reload yet. Confirm a new generation in Studio instead.'); return; }
    void handleGenerate({ sourceIds: command.sourceIds, focus: command.focus }).then((ok) => finish(ok, ok ? 'Podcast generation has started using the selected sources. Follow its progress here or in Studio.' : 'Podcast generation did not start. Check the selected sources or active generation.')).catch(() => finish(false, 'Podcast generation could not start.'));
  }, [audioCommand, sources, safeNotebookId, handleGenerate, handleCancel]);

  const formatETA = (seconds?: number): string => {
    if (!seconds) return "";
    if (seconds < 60) return `~${seconds}s`;
    return `~${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };

  if (pendingSave && pendingSave.scope === scopeKey) {
    return <div className="podcast-card podcast-player-container studypod-audio-card">
      <section className="studypod-listen" aria-labelledby="studypod-unsaved-listen-heading">
        <div className="studypod-audio-section-heading">
          <span className="studypod-audio-eyebrow">Listen</span>
          <h3 id="studypod-unsaved-listen-heading">Current audio overview</h3>
          <p>Listen or download while this page remains open. Save before closing or reloading.</p>
        </div>
        <AudioPlayer audioUrl={pendingSave.url} title={pendingSave.input.title} allowDelete={false} />
      </section>
      <section className="studypod-create" aria-labelledby="studypod-unsaved-save-heading">
        <div className="studypod-audio-section-heading">
          <span className="studypod-audio-eyebrow">Save</span>
          <h3 id="studypod-unsaved-save-heading">Episode needs saving</h3>
        </div>
        <p role="alert">{pendingSave.error}</p>
        <button type="button" disabled={isRetryingSave} onClick={() => void retrySave()}>
          {isRetryingSave ? 'Saving podcast...' : 'Retry saving podcast'}
        </button>
        <button type="button" disabled={isRetryingSave} onClick={() => {
          URL.revokeObjectURL(pendingSave.url); setPendingSave(null); handleCancel();
        }}>Discard unsaved episode</button>
      </section>
    </div>;
  }

  // Minimized view during generation
  if (isGenerating && isMinimized) {
    return (
      <div className="podcast-card podcast-minimized">
        <div className="minimized-content">
          <div className="minimized-animation">
            <div className="mini-wave"></div>
            <div className="mini-wave"></div>
            <div className="mini-wave"></div>
          </div>
          <div className="minimized-info">
            <span className="minimized-status">
              {progress?.currentSegment || 0}/{progress?.totalSegments || 0}
            </span>
            <span className="minimized-percent">
              {progress?.percentage || 0}%
            </span>
          </div>
          <div className="minimized-actions">
            <button
              className="minimized-btn"
              onClick={() => setIsMinimized(false)}
              title="Expand"
            >
              <FontAwesomeIcon icon={faExpand} />
            </button>
            <button
              className="minimized-btn cancel"
              onClick={handleCancel}
              title="Cancel"
            >
              <FontAwesomeIcon icon={faXmark} />
            </button>
          </div>
        </div>
        <div className="minimized-progress">
          <div
            className="minimized-progress-fill"
            style={{ width: `${progress?.percentage || 0}%` }}
          />
        </div>
      </div>
    );
  }

  if (transfer && !isGenerating && !isStarting) {
    return (
      <div className="podcast-card studypod-audio-card">
        <EpisodeTransferProgress transfer={transfer} cancel={() => {
          dismissedTransfer.current = { scope: scopeKey, id: transfer.episodeId };
          cancelTransfer();
        }} />
      </div>
    );
  }

  // Reuse customization for a new episode without clearing saved playback/history.
  if ((!finalAudioUrl || showAudioLab || isStarting) && !isGenerating) {
    return (
      <div className="podcast-card studypod-audio-card">
        {isStarting && (
          <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-3" data-testid="podcast-preparation">
            <div role="status" aria-live="polite" aria-atomic="true">
              <p className="font-medium"><FontAwesomeIcon icon={faArrowsRotate} spin aria-hidden="true" /> {preparationStatus?.message}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {sourceQa ? "Matching questions with source passages." : sourceReading
                  ? "Preparing excerpts for your reading."
                  : "Preparing your discussion. A long chapter can take tens of minutes on a local model."}
                {" "}You can switch notebook tabs. Keep this page open.
              </p>
            </div>
            <button type="button" className="podcast-settings-btn" onClick={handleCancel}>Cancel preparation</button>
          </div>
        )}
        {progress?.phase === "error" && (
          <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-3" role="alert">
            <div>
              <p className="font-medium">Podcast generation stopped</p>
              <p className="text-sm text-muted-foreground mt-1">{progress.message || "The audio could not be completed."}</p>
            </div>
            {script?.segments.length && usePodcastGenerationStore.getState().sourceIds.length > 0 ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Restarting records the same script from the beginning with your current audio settings.</p>
                <button type="button" className="podcast-generate-btn" onClick={handleRestartRecording} disabled={isStarting}>Restart recording from prepared script</button>
              </div>
            ) : null}
          </div>
        )}
        <section className="studypod-listen" aria-labelledby="studypod-listen-heading">
          <div className="studypod-audio-section-heading">
            <h3 id="studypod-listen-heading">Saved episodes</h3>
          </div>
          <div className="studypod-listen-history">
            <PodcastHistory
              notebookId={safeNotebookId}
              sources={sources}
              sourcesLoading={sourcesLoading}
              sourcesError={sourcesError}
              sourcesFetching={sourcesFetching}
              retrySources={() => { void retrySources(); }}
              onOpenSource={onOpenSource ? openRecordedSource : undefined}
              onPlay={playSavedEpisode}
              onDeleted={handleDeletedPodcast}
              currentAudioUrl={finalAudioUrl}
              currentPodcastId={currentPodcastId}
            />
          </div>
        </section>

        <section className="studypod-create" aria-labelledby="studypod-create-heading">
          <div className="studypod-audio-section-heading">
            <h3 id="studypod-create-heading">{sourceQa ? "Create a source Q&A" : sourceReading ? "Create a source reading" : "Create a discussion"}</h3>
            <p id="studypod-audio-source-scope" role="status" aria-live="polite">{sourceScopeMessage}</p>
          </div>
        {showAudioLab ? (
          <div id="studypod-audio-customize" className="audio-lab-overlay glassmorphism">
            <div className="audio-lab-header">
              <h4 ref={customizeHeadingRef} tabIndex={-1}>
                <FontAwesomeIcon icon={faSliders} aria-hidden="true" /> Customize audio
              </h4>
              <button
                type="button"
                className="close-lab"
                aria-label="Close audio customization"
                onClick={() => {
                  setShowAudioLab(false);
                  requestAnimationFrame(() => customizeAudioRef.current?.focus());
                }}
              >
                <FontAwesomeIcon icon={faXmark} />
              </button>
            </div>

            <fieldset disabled={isStarting} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
            <div className="lab-length-selector" style={{ marginBottom: "16px" }}>
              <Label id="episode-type-label">
                <FontAwesomeIcon icon={faPodcast} aria-hidden="true" /> Episode type
              </Label>
              <Tabs
                value={episodeType}
                onValueChange={(val) => setEpisodeType(val as typeof episodeType)}
                className="w-full"
              >
                <TabsList aria-labelledby="episode-type-label" className="grid h-auto w-full grid-cols-2 items-stretch">
                  {episodeTypes.map(({ value, label, mode }) => (
                    <TabsTrigger
                      key={value}
                      value={value}
                      className="min-w-0 flex-col whitespace-normal px-1"
                      aria-labelledby={`episode-${value}-label`}
                      aria-describedby={`episode-${value}-mode`}
                    >
                      <span id={`episode-${value}-label`}>{label}</span>{" "}
                      <span id={`episode-${value}-mode`} className="text-xs font-normal">{mode}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
                {episodeTypes.map(({ value, hint }) => (
                  <TabsContent key={value} value={value}>
                    <p className="lab-hint">{hint}</p>
                  </TabsContent>
                ))}
              </Tabs>
            </div>

            {!sourceQa && <div className="lab-length-selector" style={{ marginBottom: "16px" }}>
              <Label htmlFor="podcastFocus">
                <FontAwesomeIcon icon={faKeyboard} aria-hidden="true" /> Episode Focus
              </Label>
              <Input
                id="podcastFocus"
                value={podcastFocus}
                onChange={(event) => setPodcastFocus(event.target.value)}
                placeholder="e.g. Plato’s allegory of the cave"
                aria-describedby="episode-focus-hint"
                className="lab-input"
                maxLength={500}
              />
              <p id="episode-focus-hint" className="lab-hint">
                {sourceReading
                  ? "Leave blank to read in order. Choosing a focus requires a connected AI model."
                  : "Optional. Give the hosts a topic or question to discuss."}
              </p>
            </div>}

            <div className="lab-length-selector" style={{ marginBottom: "16px" }}>
              <span id={voiceGroupId} className="text-sm font-medium leading-none text-slate-600 dark:text-slate-200">
                <FontAwesomeIcon icon={faMicrophone} aria-hidden="true" /> Voices
              </span>
              <div
                role="radiogroup"
                aria-labelledby={voiceGroupId}
                className="audio-format-options grid w-full grid-cols-2 rounded-md bg-slate-100 p-1 dark:bg-slate-800"
              >
                {(["dialogue", "solo"] as const).map((format) => (
                  <label
                    key={format}
                    className={`flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-sm px-2 text-sm text-slate-600 dark:text-slate-200 ${
                      podcastFormat === format ? "bg-white font-semibold shadow-sm dark:bg-slate-950" : "font-medium"
                    }`}
                  >
                    <input
                      type="radio"
                      name={voiceGroupId}
                      value={format}
                      className="h-4 w-4 shrink-0 accent-indigo-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:accent-indigo-400 dark:focus-visible:outline-indigo-300"
                      checked={podcastFormat === format}
                      onChange={() => setPodcastFormat(format)}
                    />
                    {format === "dialogue" ? "Two hosts" : "Solo"}
                  </label>
                ))}
              </div>
            </div>

            <details className="audio-voice-disclosure">
              <summary>
                <span>{podcastFormat === "solo" ? "Narrator and voice settings" : "Host and voice settings"}</span>
                <span className="audio-voice-disclosure-note">
                  {podcastFormat === "solo" ? "Optional · customize narration" : "Optional · customize speakers"}
                </span>
              </summary>
              <div
                className={`audio-lab-grid${podcastFormat === "solo" ? " audio-lab-grid--solo" : ""}`}
              >
                <div className="flex flex-col gap-4">
                  <div className="lab-input-group">
                    <Label htmlFor="host1">
                      <FontAwesomeIcon icon={faKeyboard} />{" "}
                      {podcastFormat === "solo" ? "Narrator Name" : "Host 1 Name"}
                    </Label>
                    <Input
                      id="host1"
                      value={host1}
                      onChange={(e) => setHost1(e.target.value)}
                      placeholder="e.g. Alex"
                      className="lab-input"
                    />
                  </div>
                  <div className="lab-input-group">
                    <Label htmlFor="host1Voice">
                      <FontAwesomeIcon icon={faMicrophone} />{" "}
                      {podcastFormat === "solo"
                        ? "Narrator Voice"
                        : "Host 1 Voice"}
                    </Label>
                    <Select value={host1Voice} onValueChange={setHost1Voice}>
                      <SelectTrigger id="host1Voice" className="lab-input audio-voice-select flex items-center justify-between text-left text-slate-100">
                        <SelectValue placeholder="Select voice" />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-800 text-slate-100 max-h-[250px] overflow-y-auto z-[100]">
                        <div className="px-2 py-1.5 text-xs font-semibold text-slate-400">
                          Male Voices
                        </div>
                        {Object.entries(KOKORO_VOICES)
                          .filter(([_, v]) => v.gender === "male")
                          .map(([id, voice]) => (
                            <SelectItem
                              key={id}
                              value={id}
                              className="cursor-pointer hover:bg-slate-800 focus:bg-slate-800 text-slate-200"
                            >
                              {voice.name}
                            </SelectItem>
                          ))}
                        <div className="px-2 py-1.5 text-xs font-semibold text-slate-400 mt-2">
                          Female Voices
                        </div>
                        {Object.entries(KOKORO_VOICES)
                          .filter(([_, v]) => v.gender === "female")
                          .map(([id, voice]) => (
                            <SelectItem
                              key={id}
                              value={id}
                              className="cursor-pointer hover:bg-slate-800 focus:bg-slate-800 text-slate-200"
                            >
                              {voice.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {podcastFormat === "dialogue" && (
                  <div className="flex flex-col gap-4">
                    <div className="lab-input-group">
                      <Label htmlFor="host2">
                        <FontAwesomeIcon icon={faKeyboard} /> Host 2 Name
                      </Label>
                      <Input
                        id="host2"
                        value={host2}
                        onChange={(e) => setHost2(e.target.value)}
                        placeholder="e.g. Sarah"
                        className="lab-input"
                      />
                    </div>
                    <div className="lab-input-group">
                      <Label htmlFor="host2Voice">
                        <FontAwesomeIcon icon={faMicrophone} /> Host 2 Voice
                      </Label>
                      <Select value={host2Voice} onValueChange={setHost2Voice}>
                        <SelectTrigger id="host2Voice" className="lab-input audio-voice-select flex items-center justify-between text-left text-slate-100">
                          <SelectValue placeholder="Select voice" />
                        </SelectTrigger>
                        <SelectContent className="bg-slate-900 border-slate-800 text-slate-100 max-h-[250px] overflow-y-auto z-[100]">
                          <div className="px-2 py-1.5 text-xs font-semibold text-slate-400">
                            Female Voices
                          </div>
                          {Object.entries(KOKORO_VOICES)
                            .filter(([_, v]) => v.gender === "female")
                            .map(([id, voice]) => (
                              <SelectItem
                                key={id}
                                value={id}
                                className="cursor-pointer hover:bg-slate-800 focus:bg-slate-800 text-slate-200"
                              >
                                {voice.name}
                              </SelectItem>
                            ))}
                          <div className="px-2 py-1.5 text-xs font-semibold text-slate-400 mt-2">
                            Male Voices
                          </div>
                          {Object.entries(KOKORO_VOICES)
                            .filter(([_, v]) => v.gender === "male")
                            .map(([id, voice]) => (
                              <SelectItem
                                key={id}
                                value={id}
                                className="cursor-pointer hover:bg-slate-800 focus:bg-slate-800 text-slate-200"
                              >
                                {voice.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </div>
            </details>

            <button
              className={`podcast-generate-btn ${isStarting ? "loading" : ""}`}
              onClick={() => { void handleGenerate(); }}
              disabled={cannotCreateAudio || isStarting}
              aria-describedby="studypod-audio-source-scope"
              data-testid="btn-start-production"
            >
              {isStarting ? (
                <>
                  <FontAwesomeIcon icon={faArrowsRotate} spin />
                  Preparing script...
                </>
              ) : (
                <>
                  <FontAwesomeIcon icon={faPlay} />
                  {sourceQa ? "Create Q&A" : sourceReading ? "Create reading" : "Create discussion"}
                </>
              )}
            </button>
            </fieldset>

          </div>
        ) : (
          <button
            ref={customizeAudioRef}
            type="button"
            className="podcast-generate-btn"
            onClick={() => setShowAudioLab(true)}
            aria-expanded={false}
            disabled={cannotCreateAudio}
            aria-describedby="studypod-audio-source-scope"
            data-testid="btn-generate-podcast"
          >
            <FontAwesomeIcon icon={faSliders} aria-hidden="true" />
            Customize audio
          </button>
        )}

        <div className="podcast-settings-row">
          <button
            className="podcast-settings-btn"
            onClick={() => setIsProviderSettingsOpen(true)}
          >
            <FontAwesomeIcon icon={faGear} /> Voice and provider settings
          </button>
        </div>
        </section>

        <TTSProviderSettings
          isOpen={isProviderSettingsOpen}
          onClose={() => setIsProviderSettingsOpen(false)}
        />

      </div>
    );
  }

  // Generating state
  if (isGenerating) {
    return (
      <div
        className="podcast-card podcast-generating"
        data-testid="podcast-generating-card"
      >
        <div className="generating-header">
          <span className="generating-title">Generating Podcast</span>
          <div className="generating-actions">
            <button
              className="generating-action-btn"
              onClick={() => setIsMinimized(true)}
              title="Minimize"
            >
              <FontAwesomeIcon icon={faMinimize} />
            </button>
            <button
              className="generating-action-btn cancel"
              onClick={handleCancel}
              title="Cancel"
            >
              <FontAwesomeIcon icon={faXmark} />
            </button>
          </div>
        </div>

        <div className="generating-animation">
          <div className="wave-bar"></div>
          <div className="wave-bar"></div>
          <div className="wave-bar"></div>
          <div className="wave-bar"></div>
          <div className="wave-bar"></div>
        </div>

        <p className="generating-status">
          {progress?.message || "Preparing..."}
        </p>

        <div className="generating-progress">
          <div
            className="generating-progress-fill"
            style={{ width: `${progress?.percentage || 0}%` }}
          />
        </div>

        <div className="generating-meta">
          <span className="generating-percent">
            {progress?.percentage || 0}%
          </span>
          {progress?.estimatedTimeRemaining && (
            <span className="generating-eta">
              <FontAwesomeIcon icon={faClock} />{" "}
              {formatETA(progress.estimatedTimeRemaining)}
            </span>
          )}
        </div>

        <p className="generating-hint">
          {progress?.phase === "complete"
            ? progress.usingKokoro
              ? "Speech is ready. Preparing your episode… Keep this page open."
              : "Preparing browser playback. Keep this page open."
            : "Preparing audio segments. Keep this page open until the episode is saved."}
        </p>
      </div>
    );
  }

  // Final Player state - Generation Complete
  return (
    <div className="podcast-card podcast-player-container studypod-audio-card">
      <section className="studypod-listen" aria-labelledby="studypod-current-listen-heading">
        <div className="studypod-audio-section-heading">
          <h3 id="studypod-current-listen-heading" className="sr-only">Current audio overview</h3>
          {finalAudioUrl === "webspeech_fallback" && (
            <p>This episode plays in your browser. To download it, record it again with a local voice.</p>
          )}
        </div>
      <AudioPlayer
        audioUrl={finalAudioUrl!}
        takePlayRequest={takePlayRequest}
        title={script?.title || "Audio Overview"}
        notebookId={safeNotebookId}
        mediaId={
          currentPodcastId ||
          `podcast:${safeNotebookId}:${script?.title || "current"}`
        }
        mediaKind="podcast"
        sourceLabel={episodeLabel === script?.title ? undefined : episodeLabel}
        onDeleted={() => {
          // Reset the store when deleted
          // We'll trust the parent or store to update locally
          usePodcastGenerationStore.getState().reset();
        }}
      />

      {activeScript && sourceQuestions.length > 0 && (
        <details className="my-3 rounded-xl border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Questions and source passages</summary>
          {sourceQuestions.map(({segmentIndex, quote, source, lines}) => {
            return quote && (
              <div key={segmentIndex} className="mt-3 space-y-1 break-words border-t border-border pt-3">
                <p className="font-medium">{activeScript.segments[segmentIndex - 1]?.text}</p>
                <blockquote className="leading-relaxed">{quote.quote}</blockquote>
                {source && onOpenSource && (
                  <button
                    type="button"
                    data-podcast-passage={JSON.stringify([safeNotebookId, currentPodcastId, source.id, segmentIndex])}
                    className="text-left underline underline-offset-4"
                    onClick={() => openRecordedSource(source, quote.quote, lines)}
                  >
                    {lines ? "Open passage in" : "Open source"} {source.title}
                  </button>
                )}
              </div>
            );
          })}
        </details>
      )}

      {audioValidation && !audioValidation.hasSpeech && (
        <div className="podcast-validation-warning">
          <span className="validation-icon" aria-hidden="true">
            !
          </span>
          <span className="validation-text">
            Audio may be silent ({audioValidation.issues[0] || "unknown issue"}
            ). Try regenerating with different voices or speed.
          </span>
        </div>
      )}
      {audioValidation && audioValidation.hasSpeech && (
        <div className="podcast-validation-ok">
          <span className="validation-icon" aria-hidden="true">
            ✓
          </span>
          <span className="validation-text">
            Audio signal detected ({audioValidation.duration.toFixed(0)}s,{" "}
            {audioValidation.sampleRate / 1000}kHz)
          </span>
        </div>
      )}

      <div className="studypod-listen-history">
        <PodcastHistory
          notebookId={safeNotebookId}
          sources={sources}
          sourcesLoading={sourcesLoading}
          sourcesError={sourcesError}
          sourcesFetching={sourcesFetching}
          retrySources={() => { void retrySources(); }}
          onOpenSource={onOpenSource ? openRecordedSource : undefined}
          onPlay={playSavedEpisode}
          onDeleted={handleDeletedPodcast}
          currentAudioUrl={finalAudioUrl}
          currentPodcastId={currentPodcastId}
        />
      </div>
      </section>

      <section className="studypod-create studypod-create-again" aria-labelledby="studypod-create-again-heading">
        <div className="studypod-audio-section-heading">
          <h3 id="studypod-create-again-heading">{sourceQa ? "New source Q&A" : sourceReading ? "New source reading" : "New discussion"}</h3>
          <p id="studypod-audio-regenerate-scope" role="status" aria-live="polite">{sourceScopeMessage}</p>
        </div>
        <div className="player-footer episode-actions">
          <button type="button" className="footer-btn" onClick={() => { void handleGenerate(); }} disabled={cannotCreateAudio || isStarting} aria-describedby="studypod-audio-regenerate-scope">
            <FontAwesomeIcon icon={faArrowsRotate} /> {finalAudioUrl === "webspeech_fallback" ? "Retry downloadable audio" : sourceQa ? "Create another Q&A" : sourceReading ? "Create another reading" : "Create another discussion"}
          </button>
          <button ref={customizeAudioRef} aria-label="Customize audio" type="button" className="footer-btn" onClick={() => setShowAudioLab(true)} disabled={cannotCreateAudio || isStarting} aria-expanded={false} aria-controls="studypod-audio-customize" aria-describedby="studypod-audio-regenerate-scope">
            <FontAwesomeIcon icon={faSliders} aria-hidden="true" /> Customize
          </button>
          <button type="button" aria-label="Browser voice settings" className="footer-btn" onClick={() => setIsSettingsOpen(true)}>
            <FontAwesomeIcon icon={faGear} /> Voice settings
          </button>
        </div>
      </section>

      <TTSSettingsDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
      <TTSProviderSettings
        isOpen={isProviderSettingsOpen}
        onClose={() => setIsProviderSettingsOpen(false)}
      />

    </div>
  );
};

export default PodcastView;
