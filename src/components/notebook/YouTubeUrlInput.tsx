import { PlayIcon } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';

import { pastedCaptions, subtitlePreview, transcriptVideoId } from '@/lib/extraction/pastedCaptions';
import { alignRecordingCaptions, clipEndLimit, clipStartSeconds, clipTime } from '@/lib/extraction/recordingClip';
import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useUsageLimits } from '@/hooks/useUsageLimits';
import { extractVideoId } from '@/lib/extraction/youtubeExtractor';

// Check metadata before allocating decoded PCM for a compressed recording.
function recordingDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const media = new Audio();
    const url = URL.createObjectURL(file);
    const finish = (duration?: number) => {
      clearTimeout(timer);
      media.onloadedmetadata = media.onerror = null;
      media.removeAttribute('src');
      URL.revokeObjectURL(url);
      if (duration && Number.isFinite(duration) && duration > 0) resolve(duration);
      else reject(new Error('Recording duration unavailable'));
    };
    const timer = setTimeout(() => finish(), 10000);
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = () => finish();
    media.preload = 'metadata';
    media.src = url;
  });
}

interface YouTubeUrlInputProps {
  open: boolean;
  savedVideo?: { url: string; title: string; trigger: HTMLButtonElement };
  onOpenChange: (open: boolean) => void;
  onSubmit: (url: string, language: string, transcript?: string, localSpeech?: boolean) => Promise<boolean | void | 'needs-transcript'>;
}

const YouTubeUrlInput = ({ open, onOpenChange, onSubmit, savedVideo }: YouTubeUrlInputProps) => {
  const { session } = useAuth();
  const [allowUpload, setAllowUpload] = useState(false);
  const [inputUrl, setUrl] = useState('');
  const url = savedVideo?.url ?? inputUrl;
  const [manual, setManual] = useState(true);
  const [text, setText] = useState('');
  const [needsHelp, setNeedsHelp] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [reading, setReading] = useState(false);
  const reader = React.useRef<FileReader | null>(null);
  React.useEffect(() => () => reader.current?.abort(), [open]);
  const worker = React.useRef<Worker | null>(null);
  const generation = React.useRef(0);
  const [progress, setProgress] = useState('');
  const [recording, setRecording] = useState<{ excerpt?: string } | null>(null);
  const [clipStart, setClipStart] = useState('');
  const startSeconds = clipStartSeconds(clipStart);
  const stopSpeech = React.useCallback(() => {
    generation.current++;
    worker.current?.terminate();
    worker.current = null;
    setProgress('');
  }, []);
  React.useEffect(() => () => {
    generation.current++;
    worker.current?.terminate();
    worker.current = null;
  }, [open]);
  const [importIssue, setIssue] = useState('');
  React.useEffect(() => {
    if (!open) { setNeedsHelp(false); setResetNotice(false); setExpanded(false); setReading(false); setProgress(''); setRecording(null); setClipStart(''); setText(''); setIssue(''); setManual(true); setUrl(''); }
  }, [open]);
  const [language, setLanguage] = useState('en');
  const [isLoading, setIsLoading] = useState(false);
  const { status, canExtract, refreshStatus } = useUsageLimits();

  // During the portal mount the trigger can still hold focus. Radix handles
  // Escape once focus moves into the dialog.
  React.useLayoutEffect(() => {
    if (!open || !savedVideo || isLoading) return;
    const { trigger } = savedVideo;
    const doc = trigger.ownerDocument;
    const beforeFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented ||
          !trigger.isConnected || (doc.activeElement !== trigger && doc.activeElement !== doc.body)) return;
      event.preventDefault();
      onOpenChange(false);
      trigger.focus();
    };
    doc.addEventListener('keydown', beforeFocus, true);
    return () => doc.removeEventListener('keydown', beforeFocus, true);
  }, [open, savedVideo, isLoading, onOpenChange]);
  const videoId = extractVideoId(url.trim());
  const isValidYoutubeUrl = Boolean(videoId);
  const showCaptionHelp = !expanded && isValidYoutubeUrl && (needsHelp || !!savedVideo);
  const accountSave = manual && Boolean(session?.access_token);
  React.useEffect(() => { setAllowUpload(false); }, [open, manual, url, text, session?.access_token]);
  const suppliedId = transcriptVideoId(text);
  const preview = React.useMemo(() => {
    if (!manual || !videoId || !text.trim()) return null;
    try {
      const transcript = pastedCaptions(text, videoId);
      const cues = transcript.metadata.transcriptSegments ?? [];
      return {
        count: cues.length,
        href: cues.length ? `${transcript.url}&t=${Math.floor(cues[0].offset / 1000)}s` : null,
        error: '',
      };
    } catch (error) {
      return { count: 0, href: null, error: (error as Error).message };
    }
  }, [manual, text, videoId]);
  const issue = importIssue || preview?.error;

  const transcribe = async (file: File) => {
    if (!videoId || progress || text.trim() || startSeconds === null) return;
    reader.current?.abort();
    setIssue('');
    if (!file.size || file.size > 100_000_000 || !/^(audio|video)\//.test(file.type)) {
      setIssue('Choose a non-empty audio or video file up to 100 MB.');
      return;
    }
    const run = ++generation.current;
    const fail = () => {
      if (run !== generation.current) return;
      stopSpeech();
      setIssue('Could not transcribe this recording. Check your connection for the model download, try a WAV file or paste the transcript.');
    };
    try {
      setProgress('Reading audio on this device…');
      const duration = await recordingDuration(file);
      if (run !== generation.current) return;
      if (duration > 1800) {
        stopSpeech();
        setIssue('Choose a recording up to 30 minutes or import a transcript for longer videos.');
        return;
      }
      if (startSeconds + duration > clipEndLimit) {
        stopSpeech();
        setIssue('Choose a clip that ends by 16:40:00.');
        return;
      }
      const context = new OfflineAudioContext(1, 1, 16000);
      const audio = await context.decodeAudioData(await file.arrayBuffer());
      if (run !== generation.current) return;
      if (audio.length > 1800 * 16000) return fail();
      const samples = new Float32Array(audio.length);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const track = audio.getChannelData(channel);
        for (let i = 0; i < track.length; i++) samples[i] += track[i] / audio.numberOfChannels;
      }
      setProgress('Preparing local transcription…');
      const job = new Worker(new URL('../../lib/extraction/captionWorker.ts', import.meta.url), { type: 'module' });
      worker.current = job;
      job.onerror = fail;
      job.onmessage = ({ data }) => {
        if (run !== generation.current) return;
        if (data.status) { setProgress(data.status); return; }
        if (!data.words) return fail();
        stopSpeech();
        try {
          const words = alignRecordingCaptions(data.words, startSeconds);
          pastedCaptions(words, videoId);
          const excerpt = clipStart.trim()
            ? clipTime(startSeconds) + '–' + clipTime(startSeconds + Math.ceil(duration))
            : undefined;
          setRecording({ excerpt });
          setClipStart('');
          setText(words);
        } catch (error) { setIssue((error as Error).message); }
      };
      job.postMessage(samples, [samples.buffer]);
    } catch { fail(); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidYoutubeUrl || (accountSave && !allowUpload)) return;

    if (isLoading || progress || reading || (manual && (!preview || issue))) return;
    if (!manual && !canExtract()) {
      return; // UI should handle this but safety first
    }

    setIsLoading(true);
    try {
      const success = manual
        ? recording ? await onSubmit(url.trim(), language, text, true) : await onSubmit(url.trim(), language, text)
        : await onSubmit(url.trim(), language.trim() || 'en');
      if (!manual) await refreshStatus();
      if (success === 'needs-transcript') {
        setNeedsHelp(true);
        setManual(true);
        return;
      }
      if (success === false) return;
      setUrl('');
      onOpenChange(false);
    } catch (error) {
      console.error('Error adding YouTube source:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const isLimitReached = !manual && status ? status.remaining <= 0 : false;
  const suggestCaptionCheck = manual && isValidYoutubeUrl && !savedVideo && !needsHelp && !text.trim()
    && !clipStart.trim() && !issue && !reading && !progress && (!status || status.remaining > 0);

  return (
    <Dialog open={open} onOpenChange={next => { if (!savedVideo || !isLoading) onOpenChange(next); }}>
      <DialogContent
        onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault(); }}
        onCloseAutoFocus={event => {
          if (savedVideo?.trigger.isConnected) {
            event.preventDefault();
            savedVideo.trigger.focus();
          }
        }}
        data-expanded={expanded} className="[@media(max-height:360px)]:data-[expanded=true]:p-2 data-[expanded=true]:h-[94dvh] data-[expanded=true]:max-w-2xl flex max-h-[94dvh] max-w-md flex-col gap-2 overflow-y-auto p-4 sm:p-5 border-border bg-background text-foreground">
        <DialogHeader className={expanded ? "[@media(max-height:360px)]:sr-only" : undefined}>
          <DialogTitle className="flex items-center space-x-2">
            <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/20">
              <PlayIcon aria-hidden="true" className="h-5 w-5 text-red-500" />
            </div>
            <span className="text-xl font-semibold tracking-tight text-foreground">
              {savedVideo ? 'Add transcript' : 'Add YouTube video'}
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {savedVideo ? "Add captions or a recording to the saved video." : "Enter a video link and choose how to add its transcript."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className={expanded ? "flex min-h-36 flex-1 flex-col" : "-mx-1 min-h-0 space-y-3 overflow-y-auto overscroll-contain px-1 py-2"}>
            <div className={expanded ? "hidden" : "space-y-3"}>
            {savedVideo ? (
              <p className="break-words text-sm font-medium">{savedVideo.title}</p>
            ) : <>
            <Label htmlFor="youtube-url" className="text-muted-foreground text-sm">
              YouTube video URL
            </Label>
            <Input
              id="youtube-url"
              type="text"
              inputMode="url"
              autoComplete="url"
              placeholder="https://www.youtube.com/watch?v=..."
              value={url}
              disabled={isLoading || !!progress}
              onChange={(e) => { reader.current?.abort(); setRecording(null); setClipStart(''); setNeedsHelp(false); setUrl(e.target.value); setText(''); setIssue(''); }}
              className="bg-background border-input h-12 text-base"
              required
            />
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {['Recording or text', 'Find captions'].map((label, index) => (
                <Button key={label} type="button" disabled={isLoading || !!progress}
                  aria-pressed={manual === (index === 0)}
                  aria-label={label}
                  aria-describedby={index === 1 && suggestCaptionCheck ? 'youtube-link-hint' : undefined}
                  variant={manual === (index === 0) ? 'secondary' : 'ghost'}
                  className="h-auto min-h-11 flex-col gap-0 whitespace-normal px-1 py-1 text-sm aria-pressed:bg-background aria-pressed:shadow-sm"
                  onClick={() => { reader.current?.abort(); setManual(index === 0); setIssue(''); }}>
                  {index === 1 && suggestCaptionCheck && (
                    <span id="youtube-link-hint" className="text-xs font-normal text-muted-foreground">Only have a link?</span>
                  )}
                  {label}
                </Button>
              ))}
            </div>
            </>}
            </div>
            {manual ? <div className={expanded ? "flex min-h-0 flex-1 flex-col gap-2 pb-2" : "space-y-2"}>
              {showCaptionHelp && (
                <div id="youtube-hint" className="space-y-1 rounded-lg bg-muted p-3 text-sm" role={needsHelp ? 'status' : undefined}>
                  <p>On YouTube, expand the description and select <strong>Show transcript</strong> if available. Copy the words and timestamps, then paste them below.</p>
                  <a className="inline-block py-2 underline" href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer">Open video on YouTube (new tab)</a>
                </div>
              )}
              {!expanded && !text.trim() && <div className="rounded-lg border p-3 space-y-1 text-sm">
                {progress ? <>
                  <p role="status">{progress}</p>
                  <Button type="button" variant="outline" size="sm" onClick={stopSpeech}>Stop transcription</Button>
                </> : <>
                  {videoId && <>
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="youtube-clip-start" className="leading-snug">Clip start in video (optional)</Label>
                      <Input id="youtube-clip-start" className="w-28 shrink-0 tabular-nums" placeholder="0:00"
                        value={clipStart} disabled={isLoading} autoComplete="off" spellCheck={false}
                        aria-invalid={startSeconds === null} aria-describedby="youtube-clip-help"
                        onChange={event => { setClipStart(event.target.value); setIssue(''); }} />
                    </div>
                    <p id="youtube-clip-help" className={startSeconds === null ? 'text-destructive' : 'text-muted-foreground'}>
                      {startSeconds === null ? 'Use minutes:seconds or hours:minutes:seconds before 16:40:00.' : 'Leave blank for a full recording, or enter a time like 4:25 or 1:04:25.'}
                    </p>
                  </>}
                  <Label className="block cursor-pointer underline focus-within:ring-2 rounded-sm has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
                    Transcribe a recording on this device
                    <input type="file" accept="audio/*,video/*" className="sr-only" disabled={isLoading || !videoId || startSeconds === null}
                      onChange={event => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void transcribe(file);
                      }} />
                  </Label>
                  <p className="text-muted-foreground">Up to 30 minutes and 100 MB. The first use downloads Whisper. Audio stays on this device. {savedVideo ? 'Saving updates this video in place.' : 'Add Source saves the link and transcript.'}</p>
                </>}
              </div>}
              <div className={expanded ? "flex items-center justify-between gap-2 [@media(max-height:360px)]:pr-8" : "flex items-center justify-between gap-2"}>
                <div>
                  <Label htmlFor="youtube-words">Video transcript</Label>
                  {preview && !issue && <p id="youtube-timing" className="text-sm text-muted-foreground">
                    {preview.href ? <>
                      <span>{preview.count} {preview.count === 1 ? 'timestamp' : 'timestamps'}</span>{' · '}
                      <a href={preview.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Check first timestamp on YouTube</a>
                    </> : 'Text only. You can cite lines, but video jumps need timestamps.'}
                  </p>}
                </div>
                {(expanded || !!text.trim()) && <Button type="button" size="sm" variant="outline"
                  aria-expanded={expanded} aria-controls="youtube-words" disabled={reading || isLoading}
                  onClick={() => setExpanded(value => !value)}>
                  {expanded ? 'Collapse' : 'Expand'}
                </Button>}
              </div>
              {!expanded && !showCaptionHelp && !text.trim() && <p id="youtube-hint" className="text-sm text-muted-foreground">
                On {isValidYoutubeUrl ? <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer" className="underline">YouTube</a> : "YouTube"}, expand the description and select Show transcript. Copy the words with timestamps to jump back to the video.
              </p>}
              <textarea id="youtube-words" aria-describedby={issue ? "youtube-review" : preview ? "youtube-timing" : expanded || text.trim() ? undefined : "youtube-hint"} aria-invalid={!!issue}
                data-expanded={expanded} className="w-full rounded-md border border-input bg-background px-3 py-2 text-base data-[expanded=true]:flex-1 data-[expanded=true]:min-h-20 scroll-pb-4 data-[expanded=true]:resize-none"
                rows={3} placeholder="0:12 The first idea…" value={text} required disabled={isLoading || !!progress}
                onChange={e => { reader.current?.abort(); if (allowUpload) setResetNotice(true); if (!e.target.value.trim()) setRecording(null); setClipStart(''); setText(e.target.value); setIssue(''); }} />
              <Label data-expanded={expanded} className="data-[expanded=true]:hidden block text-sm underline cursor-pointer focus-within:ring-2 rounded-sm">
                Import a transcript file (.txt, .srt, .vtt)
                <input type="file" accept=".txt,.srt,.vtt,text/plain,text/vtt" className="sr-only" disabled={isLoading || !!progress || !isValidYoutubeUrl}
                  onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    reader.current?.abort();
                    setIssue('');
                    if (!/\.(txt|srt|vtt)$/i.test(file.name) || file.size > 1_000_000) {
                      setIssue('Choose a .txt, .srt or .vtt file up to 1 MB.');
                      return;
                    }
                    const next = new FileReader();
                    reader.current = next;
                    setReading(true);
                    next.onloadend = () => { if (reader.current === next) setReading(false); };
                    next.onerror = () => setIssue('Could not read this file. Paste the transcript instead.');
                    next.onload = () => {
                      const raw = String(next.result);
                      try {
                        const words = /\.txt$/i.test(file.name) ? raw : subtitlePreview(raw);
                        pastedCaptions(words, extractVideoId(url.trim())!);
                        setRecording(null); setClipStart(''); setText(words);
                      } catch (error) { setIssue((error as Error).message); }
                    };
                    next.readAsText(file);
                  }} />
              </Label>
            </div> : <>
            <div className="space-y-2">
              <Label htmlFor="youtube-language" className="text-muted-foreground text-sm">
                Preferred transcript language
              </Label>
              <Input
                id="youtube-language"
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
                placeholder="en, ja, fr, zu..."
                className="bg-background border-input h-10"
                aria-describedby="youtube-language-help"
              />
              <p id="youtube-language-help" className="text-xs text-muted-foreground">
                StudyPod uses this language when multiple caption tracks are available.
              </p>
            </div>

            <div className="flex flex-wrap gap-2 items-center px-1">
              <p id="youtube-caption-check" className="text-sm text-muted-foreground">
                StudyPod checks YouTube for captions. If none are available, the video link is saved without a transcript.
              </p>
              {status && (
                <div className={`flex items-center space-x-1.5 px-2 py-0.5 rounded-full border ${isLimitReached ? 'border-red-500/30 bg-red-500/10 text-red-400' : 'border-green-500/20 bg-green-500/5 text-green-400/80'} transition-colors duration-500`}>
                  <div className={`w-1 h-1 rounded-full ${isLimitReached ? 'bg-red-500 animate-pulse' : 'bg-green-500'} `} />
                  <span className="text-[10px] font-medium tracking-tight">
                    {status.used} / {status.limit} used today
                  </span>
                </div>
              )}
            </div>
            </>}
          </div>

          {manual && !issue && text.trim() && videoId && <p id="youtube-review" role="status" className="text-sm text-muted-foreground">
            {recording ? <>Machine transcript. {recording.excerpt && <strong>Excerpt {recording.excerpt}. </strong>}Check the words and timing against your video before saving.</> : suppliedId === videoId ? 'Video ID matches the link.' : suppliedId
              ? 'Video ID mismatch. Check the link before saving.'
              : 'Unverified transcript. Check that the words match this video.'}
          </p>}
          <span aria-live="polite" className="sr-only">{accountSave && resetNotice && !allowUpload ? 'Transcript changed. Confirm saving to your account again.' : ''}</span>
          {accountSave && !issue && text.trim() && videoId && (
            <label className="flex items-center gap-2 py-1 text-sm text-foreground">
              <input type="checkbox" className="size-4 shrink-0" checked={allowUpload}
                onChange={e => { setResetNotice(false); setAllowUpload(e.target.checked); }} />
              Save the link and transcript to my StudyPod account. Audio stays on this device.
            </label>
          )}
          {manual && issue && <div id="youtube-review" role="alert" className="text-sm text-destructive">
            {issue}
            {importIssue && text.trim() && <button type="button" className="ml-1 underline text-foreground" onClick={() => setIssue('')}>Keep current transcript</button>}
          </div>}
          <div className="flex shrink-0 gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 flex-1"
              disabled={!!savedVideo && isLoading}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              aria-describedby={!manual ? "youtube-caption-check" : issue || (text.trim() && videoId) ? "youtube-review" : undefined}
              className="min-h-11 flex-1"
              disabled={(accountSave && !allowUpload) || reading || !!progress || (manual && (!!issue || !text.trim())) || !url.trim() || !isValidYoutubeUrl || isLoading || isLimitReached}
            >
              {reading ? 'Reading…' : isLoading ? (manual ? 'Saving…' : 'Extracting...') : isLimitReached ? 'Limit Reached' : !isValidYoutubeUrl && url.trim() ? 'Invalid URL' : savedVideo ? 'Save transcript' : 'Add Source'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default YouTubeUrlInput;
