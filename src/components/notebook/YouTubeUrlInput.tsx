
import { pastedCaptions, transcriptVideoId } from '@/lib/extraction/pastedCaptions';
import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useUsageLimits } from '@/hooks/useUsageLimits';
import { extractVideoId } from '@/lib/extraction/youtubeExtractor';

interface YouTubeUrlInputProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (url: string, language: string, transcript?: string) => Promise<boolean | void | 'needs-transcript'>;
}

const YouTubeUrlInput = ({ open, onOpenChange, onSubmit }: YouTubeUrlInputProps) => {
  const [url, setUrl] = useState('');
  const [manual, setManual] = useState(false);
  const [text, setText] = useState('');
  const reader = React.useRef<FileReader | null>(null);
  React.useEffect(() => () => reader.current?.abort(), [open]);
  const [issue, setIssue] = useState('');
  React.useEffect(() => {
    if (!open) { setText(''); setIssue(''); setManual(false); setUrl(''); }
  }, [open]);
  const [language, setLanguage] = useState('en');
  const [isLoading, setIsLoading] = useState(false);
  const { status, canExtract, refreshStatus } = useUsageLimits();
  const videoId = extractVideoId(url.trim());
  const isValidYoutubeUrl = Boolean(videoId);
  const suppliedId = transcriptVideoId(text);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidYoutubeUrl) return;

    if (isLoading) return;
    if (manual) {
      try { pastedCaptions(text, extractVideoId(url.trim())!); }
      catch (error) { setIssue((error as Error).message); return; }
    } else if (!canExtract()) {
      return; // UI should handle this but safety first
    }

    setIsLoading(true);
    try {
      const success = manual
        ? await onSubmit(url.trim(), language, text)
        : await onSubmit(url.trim(), language.trim() || 'en');
      if (!manual) await refreshStatus();
      if (success === 'needs-transcript') {
        setManual(true);
        setText('');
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-md border-border bg-background text-foreground">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/20">
              <i className="fi fi-rr-play-alt h-5 w-5 text-red-500"></i>
            </div>
            <span className="text-xl font-semibold tracking-tight text-foreground">
              Add YouTube video
            </span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-6 pt-2">
          <div className="space-y-3">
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
              disabled={isLoading}
              onChange={(e) => { reader.current?.abort(); setUrl(e.target.value); setText(''); setIssue(''); }}
              className="bg-background border-input h-12 text-base"
              required
            />
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {['Find captions', 'Paste transcript'].map((label, index) => (
                <Button key={label} type="button" disabled={isLoading}
                  aria-pressed={manual === Boolean(index)}
                  variant={manual === Boolean(index) ? 'secondary' : 'ghost'}
                  className="h-auto min-h-10 whitespace-normal px-1 text-sm aria-pressed:bg-background aria-pressed:shadow-sm"
                  onClick={() => { reader.current?.abort(); setManual(Boolean(index)); setIssue(''); }}>
                  {label}
                </Button>
              ))}
            </div>
            {manual ? <div className="space-y-2">
              <Label htmlFor="youtube-words">Video transcript</Label>
              <p id="youtube-hint" className="text-sm text-muted-foreground">
                On {isValidYoutubeUrl ? <a href={`https://www.youtube.com/watch?v=${extractVideoId(url.trim())}`} target="_blank" rel="noopener noreferrer" className="underline">YouTube</a> : "YouTube"}, expand the description and select Show transcript. Copy the words with timestamps to jump back to the video.
              </p>
              <textarea id="youtube-words" aria-describedby="youtube-hint" aria-invalid={!!issue}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-base"
                rows={5} placeholder="0:12 The first idea…" value={text} required disabled={isLoading}
                onChange={e => { reader.current?.abort(); setText(e.target.value); setIssue(''); }} />
              <Label className="block text-sm underline cursor-pointer focus-within:ring-2 rounded-sm">
                Import a transcript file (.txt)
                <input type="file" accept=".txt,text/plain" className="sr-only" disabled={isLoading || !isValidYoutubeUrl}
                  onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    reader.current?.abort();
                    setText('');
                    setIssue('');
                    if (!/\.txt$/i.test(file.name) || file.size > 1_000_000) {
                      setIssue('Choose a .txt file up to 1 MB.');
                      return;
                    }
                    const next = new FileReader();
                    reader.current = next;
                    next.onerror = () => setIssue('Could not read this file. Paste the transcript instead.');
                    next.onload = () => {
                      const words = String(next.result);
                      try {
                        pastedCaptions(words, extractVideoId(url.trim())!);
                        setText(words);
                      } catch (error) { setIssue((error as Error).message); }
                    };
                    next.readAsText(file);
                  }} />
              </Label>
              {!issue && text.trim() && videoId && <p role="status" className="text-sm text-muted-foreground">
                {suppliedId === videoId ? 'Video ID matches the link.' : suppliedId
                  ? 'Video ID mismatch. Check the link before saving.'
                  : 'Unverified transcript. Check that the words match this video.'}
              </p>}
              {issue && <p role="alert" className="text-sm text-destructive">{issue}</p>}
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
              <p className="text-xs text-muted-foreground italic">
                Chat and Studio need captions. If none are available, paste a transcript using the same link.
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

          <div className="flex space-x-3 pt-2">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="flex-1"
              disabled={(manual && !text.trim()) || !url.trim() || !isValidYoutubeUrl || isLoading || isLimitReached}
            >
              {isLoading ? (manual ? 'Saving…' : 'Extracting...') : isLimitReached ? 'Limit Reached' : !isValidYoutubeUrl && url.trim() ? 'Invalid URL' : 'Add Source'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default YouTubeUrlInput;
