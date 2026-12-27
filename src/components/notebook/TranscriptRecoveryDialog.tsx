import { useState } from "react";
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

export function VideoChatRecovery({ video, notebookId }: {
  video: Omit<SavedVideo, "trigger">;
  notebookId: string;
}) {
  const [selection, setSelection] = useState<SavedVideo | null>(null);
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-3 sm:px-8">
      <div className="rounded-xl border bg-card p-4 text-sm leading-6 text-card-foreground">
        <h2 className="font-semibold [overflow-wrap:anywhere]">{video.title}</h2>
        <p className="mb-3 mt-1">Only the video link is saved. Add captions, paste the transcript or choose a recording to ask questions about what was said.</p>
        <Button type="button" className="min-h-11" aria-haspopup="dialog"
          onClick={event => setSelection({ ...video, trigger: event.currentTarget })}>
          Add transcript to chat
        </Button>
        {selection && <TranscriptRecoveryDialog notebookId={notebookId} video={selection} onClose={() => setSelection(null)} />}
      </div>
    </div>
  );
}
