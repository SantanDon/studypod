import { useEffect, useState } from "react";
import { useYoutubeProcessing } from "@/hooks/useYoutubeProcessing";
import { Button } from "@/components/ui/button";
import YouTubeUrlInput from "./YouTubeUrlInput";

export type SavedVideo = { id: string; title: string; url: string; trigger: HTMLButtonElement };

export function TranscriptRecoveryDialog({ video, notebookId, onClose }: {
  video: SavedVideo;
  notebookId: string;
  onClose: () => void;
}) {
  const { recoverYoutubeTranscript } = useYoutubeProcessing();
  return (
    <YouTubeUrlInput
      open
      savedVideo={video}
      onOpenChange={open => { if (!open) onClose(); }}
      onSubmit={(url, _language, text, localSpeech) =>
        recoverYoutubeTranscript(video.id, notebookId, url, text ?? "", localSpeech)}
    />
  );
}

export function VideoChatRecovery({ videos, notebookId, compact }: {
  videos: Omit<SavedVideo, "trigger">[];
  notebookId: string;
  compact: boolean;
}) {
  const [selectedId, setSelectedId] = useState("");
  const [selection, setSelection] = useState<SavedVideo | null>(null);
  const video = videos.find(item => item.id === selectedId) ?? videos[0];
  const selectionExists = !!selection && videos.some(item => item.id === selection.id && item.url === selection.url);
  useEffect(() => {
    if (selection && !selectionExists) setSelection(null);
  }, [selection, selectionExists]);
  if (!video) return null;

  const controls = (
    <>
      {videos.length > 1 ? (
        <label className="block font-medium">
          Choose a video to transcribe
          <select className="mt-1 block min-h-11 w-full max-w-full rounded-lg border bg-background px-2"
            value={video.id} onChange={event => setSelectedId(event.target.value)}>
            {videos.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {item.title}</option>)}
          </select>
        </label>
      ) : <h2 className="font-semibold [overflow-wrap:anywhere]">{video.title}</h2>}
      <p className="mb-3 mt-1">
        {compact ? "Chat uses the ready sources. Add a transcript to include this video." :
          (videos.length === 1 ? "Only the video link is saved. " : "Only the video links are saved. ") +
          "Add captions, paste a transcript or choose a recording to ask questions about what was said."}
      </p>
      <Button type="button" className="min-h-11" aria-haspopup="dialog"
        onClick={event => setSelection({ ...video, trigger: event.currentTarget })}>
        Add transcript to chat
      </Button>
      {selection && selectionExists && <TranscriptRecoveryDialog notebookId={notebookId} video={selection} onClose={() => setSelection(null)} />}
    </>
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-3 text-sm leading-6 sm:px-8">
      {compact ? (
        <details className="rounded-xl border bg-card px-4 text-card-foreground">
          <summary className="min-h-11 cursor-pointer py-2.5 font-medium">
            {videos.length} {videos.length === 1 ? "video needs" : "videos need"} a transcript
          </summary>
          <div className="pb-4">{controls}</div>
        </details>
      ) : <div className="rounded-xl border bg-card p-4 text-card-foreground">{controls}</div>}
    </div>
  );
}
