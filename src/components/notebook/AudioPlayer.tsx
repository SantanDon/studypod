import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ChevronDown,
  BookOpen,
  Podcast,
  Play,
  Pause,
  RotateCcw,
  Volume2,
  Download,
  MoreVertical,
  Trash2,
  Loader2,
  RefreshCw,
  AlertTriangle,
} from "lucide-react";
import { useAudioPlayer } from "./hooks/useAudioPlayer";

interface AudioPlayerProps {
  audioUrl: string;
  takePlayRequest?: (url: string) => boolean | import("@/hooks/useEpisodeTransfer").BeginningResume;
  title?: string;
  recordingDetails?: string;
  onChangeVoice?: () => void;
  notebookId?: string;
  mediaId?: string;
  mediaKind?: "podcast" | "audiobook";
  sourceLabel?: string;
  allowDelete?: boolean;
  expiresAt?: string | null;
  onError?: () => void;
  onDeleted?: () => void;
  onRetry?: () => void;
  onUrlRefresh?: (notebookId: string) => void;
}

const AudioPlayer = ({
  audioUrl,
  takePlayRequest,
  title = "Deep Dive Conversation",
  recordingDetails,
  onChangeVoice,
  notebookId,
  mediaId,
  mediaKind = "podcast",
  sourceLabel,
  allowDelete = true,
  expiresAt,
  onError,
  onDeleted,
  onRetry,
  onUrlRefresh,
}: AudioPlayerProps) => {
  const playerId = useId();
  const playerRef = useRef<HTMLDivElement>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const [skipHost, setSkipHost] = useState<HTMLDivElement | null>(null);
  const savedAudio = Boolean(notebookId && mediaId);
  useEffect(() => {
    if (!savedAudio) return;
    // Place the shortcut before page navigation without moving or remounting audio.
    // Never move focus automatically: loading or restoring audio must not steal it.
    const host = document.createElement("div");
    document.body.insertBefore(host, document.body.firstChild);
    setSkipHost(host);
    return () => { host.remove(); };
  }, [savedAudio]);

  const { state, refs, handlers } = useAudioPlayer({
    audioUrl,
    takePlayRequest,
    title,
    notebookId,
    mediaId,
    mediaKind,
    expiresAt,
    onError,
    onDeleted,
    onRetry,
    onUrlRefresh,
  });

  const {
    isPlaying,
    currentTime,
    duration,
    volume,
    loading,
    isDeleting,
    isDownloading,
    audioError,
    autoRetryInProgress,
    playbackRate,
    resumedFrom,
  } = state;
  const { audioRef } = refs;
  const {
    togglePlayPause,
    handleSeek,
    handleVolumeChange,
    handlePlaybackRateChange,
    restart,
    retryLoad,
    downloadAudio,
    deleteAudio,
    formatTime,
  } = handlers;

  const Artwork = mediaKind === "audiobook" ? BookOpen : Podcast;
  const hasRecording = audioUrl !== "webspeech_fallback";

  return (
    <>
    {savedAudio && skipHost && createPortal(
      <a href={`#${playerId}`} className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:bg-background focus:p-3 focus:text-foreground focus:shadow-lg focus:ring-2 focus:ring-primary"
        onClick={(event) => {
          event.preventDefault();
          const target = playRef.current?.disabled ? playerRef.current : playRef.current;
          target?.focus();
          target?.scrollIntoView?.({ block: "nearest" });
        }}>Skip to audio: {title}</a>, skipHost)}
    <Card id={playerId} ref={playerRef} tabIndex={-1} aria-label={`${title} audio player`} className="min-w-0 rounded-2xl bg-gradient-to-br from-indigo-50/90 via-card to-card p-4 shadow-sm hover:scale-100 dark:from-indigo-950/60">
      <audio ref={audioRef} src={hasRecording ? audioUrl : undefined} preload={takePlayRequest ? "auto" : "metadata"} />

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-3">
          <div className="grid h-14 w-11 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-900 text-white shadow-sm ring-1 ring-inset ring-white/20" aria-hidden="true">
            <Artwork className="h-6 w-6" strokeWidth={1.6} />
          </div>
          <div className="min-w-0">
            <p title={sourceLabel} className="mb-0.5 truncate text-sm font-semibold text-indigo-700 dark:text-indigo-300">
              {mediaKind === "audiobook" ? "Audiobook" : sourceLabel || "Podcast"}
            </p>
            <h4 className="break-words text-lg font-semibold leading-snug text-foreground">{title}</h4>
            {recordingDetails && <p className="mt-1 break-words text-sm leading-5 text-foreground/80">{recordingDetails}</p>}
            {resumedFrom > 0 && (
              <p className="mt-1 text-sm text-muted-foreground" role="status">
                Resumed at {formatTime(resumedFrom)}
              </p>
            )}
          </div>
        </div>
        {hasRecording && (
          <div className={onChangeVoice ? "ml-auto flex flex-col gap-1" : "ml-auto flex items-center gap-1"}>
            <Button variant="outline" size="sm" className="min-h-11 gap-2 rounded-xl shadow-none" onClick={downloadAudio} disabled={loading || !!audioError || isDownloading}>
              {isDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {isDownloading ? "Downloading..." : "Download"}
            </Button>
            {onChangeVoice && (
              <Button variant="ghost" size="sm" className="min-h-11 rounded-xl text-primary" onClick={onChangeVoice}>
                Change voice
              </Button>
            )}
            {allowDelete && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="min-h-11 min-w-11" disabled={isDeleting} aria-label={`${title} audio options`}>
                    {isDeleting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <MoreVertical className="h-4 w-4" />
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={deleteAudio}
                    className="min-h-11 text-red-600 focus:text-red-600"
                    disabled={isDeleting}
                  >
                    <Trash2 className="h-4 w-4 mr-2" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      {/* Auto-refresh indicator */}
      {autoRetryInProgress && (
        <div className="flex items-center justify-between p-3 bg-blue-50 rounded-md border border-blue-200">
          <div className="flex items-center space-x-2">
            <Loader2 className="h-4 w-4 text-blue-600 animate-spin" />
            <span className="text-sm text-blue-600">
              Refreshing audio access...
            </span>
          </div>
        </div>
      )}

      {/* Error State */}
      {audioError && !autoRetryInProgress && (
        <div className="flex items-center justify-between p-3 bg-red-50 rounded-md border border-red-200">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <span className="text-sm text-red-600">{audioError}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry || retryLoad}
            className="min-h-11 text-red-600 border-red-300 hover:bg-red-50"
          >
            <RefreshCw className="h-4 w-4 mr-1" />
            Retry
          </Button>
        </div>
      )}

      {/* Progress Bar */}
      <div className="mt-2">
        <Slider
          value={[currentTime]}
          max={duration || 100}
          step={1}
          onValueChange={handleSeek}
          className="min-h-11 w-full"
          disabled={loading || !!audioError}
          aria-label={`${title} playback position`}
          aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
        />
        <div className="-mt-1 flex justify-between text-sm font-medium tabular-nums text-foreground/80">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-2 mt-3 border-t pt-3">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 min-w-11"
            onClick={restart}
            disabled={loading || !!audioError}
            aria-label="Restart from the beginning"
          >
            <RotateCcw className="h-4 w-4" />
          </Button>

          <Button
            variant="default"
            size="sm"
            ref={playRef}
            onClick={togglePlayPause}
            disabled={loading || !!audioError}
            className="h-12 w-12 rounded-full bg-indigo-700 text-white shadow-md hover:bg-indigo-800"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {loading ? (
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />
            ) : isPlaying ? (
              <Pause stroke="white" className="h-5 w-5 !text-white" />
            ) : (
              <Play stroke="white" className="h-5 w-5 !text-white" />
            )}
          </Button>

          {hasRecording && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-description="Change playback speed" title="Playback speed"
                  className="min-h-11 w-16 rounded-full border border-input gap-1 px-1 text-sm tabular-nums"
                >
                  {playbackRate}x <ChevronDown aria-hidden="true" className="h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-20">
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                  <DropdownMenuItem
                    key={rate}
                    onClick={() => handlePlaybackRateChange(rate)}
                    className={playbackRate === rate ? "min-h-11 bg-accent" : "min-h-11"}
                  >
                    {rate}x
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasRecording && (
          <div className="flex items-center gap-2 w-24">
            <Volume2 className="h-4 w-4 text-muted-foreground" />
            <Slider
              value={[volume]}
              max={1}
              step={0.1}
              onValueChange={handleVolumeChange}
              className="min-h-11 flex-1"
              aria-label="Volume"
              aria-valuetext={`${Math.round(volume * 100)}%`}
            />
          </div>
        )}
      </div>
    </Card>
    </>
  );
};

export default AudioPlayer;
