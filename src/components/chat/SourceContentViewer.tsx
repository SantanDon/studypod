
import { useEffect, useId, useRef, useState } from 'react';
import { useAudiobookWorkspace } from '@/hooks/useAudiobookWorkspace';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Citation } from '@/types/message';
import { Button } from '@/components/ui/button';
import { extractVideoId } from '@/lib/extraction/youtubeExtractor';
import { createSourceLearningQuestion, queueSourceLearningQuestion, type SourceLearningAction } from '@/lib/sources/sourceLearningQuestion';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';

function safeYoutubeUrl(value?: string | null) {
  if (!value || !extractVideoId(value)) return;
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  return url;
}

interface SourceContentViewerProps {
  notebookId?: string;
  citation: Citation | null;
  sourceContent?: string;
  sourceSummary?: string;
  sourceUrl?: string;
  sourceMetadata?: {
    transcriptProvider?: string;
    transcriptMode?: string;
    transcriptLanguage?: string | null;
    timestampedTranscript?: boolean;
    timingQuality?: 'provider' | 'mixed' | 'inferred' | 'none';
    transcriptQuality?: { tier?: string; score?: number; warnings?: string[] };
    providerCapabilities?: { seekableCitations?: boolean; timestampedSegments?: boolean };
    transcriptSegments?: Array<{ text: string; offset: number; duration: number; lang?: string | null; timingSource?: 'provider' | 'inferred' }>;
  };
  className?: string;
  isOpenedFromSourceList?: boolean;
  isVideoPassage?: boolean;
  hasParentHeading?: boolean;
}

const SourceContentViewer = ({ 
  notebookId,
  citation, 
  sourceContent, 
  sourceSummary,
  sourceUrl,
  sourceMetadata,
  className = '',
  isOpenedFromSourceList = false,
  isVideoPassage = false,
  hasParentHeading = false,
}: SourceContentViewerProps) => {
  const { listener } = useAudiobookWorkspace();
  const [filter, setFilter] = useState('');
  const [shown, setShown] = useState(100);
  useEffect(() => { setFilter(''); setShown(100); }, [citation?.source_id, citation?.citation_id, citation?.chunk_lines_from, isVideoPassage]);
  const searchingPassage = isVideoPassage && !!filter.trim();
  const highlightedContentRef = useRef<HTMLDivElement>(null);
  const citedTextId = useId();
  const scrollAreaViewportRef = useRef<HTMLDivElement>(null);
  
  // Control accordion state based on how the viewer was opened
  const [accordionValue, setAccordionValue] = useState<string>(
    isOpenedFromSourceList ? "guide" : ""
  );

  // Check if we have valid citation line data (indicating a real citation click)
  const hasValidCitationLines = citation && 
    typeof citation.chunk_lines_from === 'number' && 
    typeof citation.chunk_lines_to === 'number' &&
    citation.chunk_lines_from > 0;

  useEffect(() => {
    if (!hasValidCitationLines || !sourceContent || searchingPassage) return;
    const line = highlightedContentRef.current;
    const viewport = scrollAreaViewportRef.current?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]');
    if (!line || !viewport) return;

    // At large mobile text sizes the heading, guide and passage scroll together.
    const viewer = viewport.closest<HTMLElement>('.notebook-source-viewer');
    // Transfer focus after a lazy load only while the reader still has
    // its initial heading focused. Never pull users out of search or Back.
    if (viewer?.querySelector('h2') === document.activeElement) {
      line.focus({ preventScroll: true });
    }
    const eventTarget = viewer ?? viewport;
    const align = () => {
      const scroller = viewer && getComputedStyle(viewer).overflowY === 'auto' ? viewer : viewport;
      if (scroller === viewer && accordionValue) return;
      const offset = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - Math.max(0, (scroller.clientHeight - line.offsetHeight) / 2);
    };
    const frame = requestAnimationFrame(align);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(align);
    observer?.observe(viewport);
    observer?.observe(line);
    if (line.parentElement) observer?.observe(line.parentElement);

    // Let readers scroll away without a later resize pulling them back.
    const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
    const stop = () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      events.forEach(event => eventTarget.removeEventListener(event, stop));
    };
    events.forEach(event => eventTarget.addEventListener(event, stop, { passive: true }));
    return stop;
  }, [citation?.citation_id, citation?.chunk_lines_from, citation?.chunk_lines_to, citation?.source_id, hasValidCitationLines, sourceContent, accordionValue, searchingPassage]);

  // Close guide when a real citation is clicked (has valid line data)
  useEffect(() => {
    if (hasValidCitationLines) {
      console.log('SourceContentViewer: Closing guide for real citation');
      setAccordionValue("");
    }
  }, [hasValidCitationLines]);

  if (!citation || !sourceContent) {
    return (
      <div className="p-4 text-center text-gray-500">
        <p className="text-sm">Select a citation to view source content</p>
      </div>
    );
  }

  const transcriptLabel = sourceMetadata?.transcriptProvider === 'whisper-local'
    ? 'On-device transcript (Whisper)'
    : sourceMetadata?.transcriptProvider === 'user'
      ? 'Reader-supplied transcript'
      : 'Video transcript';

  const getSourceIcon = (type: string) => {
    if (type === 'youtube' || type === 'video') {
      return (
        <svg className="w-full h-full text-red-500 fill-current" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          <path d="M23.498 6.163c-.272-.98-1.09-1.755-2.115-2.021C19.516 3.6 12 3.6 12 3.6s-7.516 0-9.383.542C1.59 4.408.773 5.184.5 6.163.003 7.984 0 12 0 12s.003 4.015.5 5.837c.272.98 1.09 1.755 2.115 2.021C4.484 20.4 12 20.4 12 20.4s7.516 0 9.383-.542c1.025-.266 1.843-1.042 2.115-2.021.497-1.822.5-5.837.5-5.837s-.003-4.015-.5-5.837zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
        </svg>
      );
    }

    const iconMap: Record<string, string> = {
      'pdf': '/file-types/PDF.svg',
      'text': '/file-types/TXT.png',
      'website': '/file-types/WEB.svg',
      'youtube': '/file-types/MP3.png',
      'audio': '/file-types/MP3.png',
      'doc': '/file-types/DOC.png',
      'multiple-websites': '/file-types/WEB.svg',
      'copied-text': '/file-types/TXT.png'
    };

    const iconUrl = iconMap[type] || iconMap['text']; // fallback to TXT icon
    
    return (
      <img 
        src={iconUrl} 
        alt={`${type} icon`} 
        className="w-full h-full object-contain"
        onError={(e) => {
          // Fallback to a simple text indicator if image fails to load
          const target = e.target as HTMLImageElement;
          target.style.display = 'none';
          target.parentElement!.innerHTML = '📄';
        }}
      />
    );
  };


  const timestampSegments = sourceMetadata?.transcriptSegments || [];
  const needle = filter.trim().toLowerCase();
  const matches = needle ? timestampSegments.filter(s => s.text.toLowerCase().includes(needle)) : timestampSegments;
  const formatMoment = (offsetMs: number) => {
    const totalSeconds = Math.max(0, Math.floor(offsetMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
      : `${minutes}:${String(seconds).padStart(2, '0')}`;
  };
  const videoUrl = safeYoutubeUrl(sourceUrl);
  const seekUrl = safeYoutubeUrl(citation.seek_url)?.href;
  const youtubeMomentUrl = (offsetMs: number) => {
    if (!videoUrl || !Number.isFinite(offsetMs) || offsetMs < 0) return;
    const url = new URL(videoUrl.href);
    url.searchParams.set('t', `${Math.floor(offsetMs / 1000)}s`);
    return url.href;
  };

  // Split content into lines for highlighting
  const lines = sourceContent.split('\n');
  
  // Determine the highlight range based on whether we have valid citation line data
  let startLine: number;
  let endLine: number;
  
  if (hasValidCitationLines) {
    // For real citations with valid line data, highlight the specific lines
    startLine = citation.chunk_lines_from!;
    endLine = citation.chunk_lines_to!;
    console.log('SourceContentViewer: Will highlight lines', { startLine, endLine });
  } else {
    // For source list clicks or citations without line data, don't highlight
    startLine = -1;
    endLine = -1;
    console.log('SourceContentViewer: No highlighting (no valid line data)');
  }

  // Saved captions include the cue on the line. An untimed introduction can
  // shift every segment index, so never derive a time from the line number.
  const citedLine = isVideoPassage ? lines[startLine - 1] : undefined;
  const cue = citedLine?.match(/^\s*\[(?:(\d{1,2}):)?(\d{1,4}):([0-5]\d)\]\s*/);
  const getCitedMoment = () => {
    if (!citedLine) return;
    if (seekUrl) {
      return { href: seekUrl, label: citation.timestamp_label || cue?.[0].trim().slice(1, -1) };
    }
    if (sourceMetadata?.providerCapabilities?.seekableCitations === false) return;
    const seconds = cue
      ? Number(cue[1] || 0) * 3600 + Number(cue[2]) * 60 + Number(cue[3])
      : citation.timestamp_seconds;
    const matching = seconds === undefined
      ? timestampSegments.filter(segment => segment.timingSource !== 'inferred' && segment.text.trim() === citedLine.trim())
      : [];
    const offset = seconds !== undefined ? seconds * 1000 : matching.length === 1 ? matching[0].offset : undefined;
    if (offset === undefined || !Number.isFinite(offset) || offset < 0) return;
    return { href: youtubeMomentUrl(offset), label: formatMoment(offset) };
  };
  const moment = getCitedMoment();

  // Match the stored text, including cues beyond the metadata preview.
  // Never reuse the active citation's timestamp for a different line.
  const renderPassageMatches = () => {
    const results = lines.filter(line => line.toLowerCase().includes(needle));
    return (
      <>
        <p role="status" className="mb-2 text-sm text-muted-foreground">
          {results.length ? `${results.length} matching ${results.length === 1 ? 'passage' : 'passages'}` : 'No matching passages.'}
        </p>
        {results.slice(0, shown).map((line, index) => {
          const match = line.match(/^\s*\[(?:(\d{1,2}):)?(\d{1,4}):([0-5]\d)\]\s*/);
          const href = match && sourceMetadata?.providerCapabilities?.seekableCitations !== false
            ? youtubeMomentUrl((Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000)
            : undefined;
          return href ? (
            <a key={index} href={href} target="_blank" rel="noopener noreferrer"
              className="block min-h-11 rounded-md px-2 py-3 text-base text-violet-800 underline underline-offset-4 [overflow-wrap:anywhere] hover:bg-violet-50 dark:text-violet-200 dark:hover:bg-violet-950">
              {line}<span className="sr-only"> (opens YouTube in a new tab)</span>
            </a>
          ) : <p key={index} className="py-2 [overflow-wrap:anywhere]">{line}</p>;
        })}
        {results.length > shown && (
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setShown(n => n + 100)}>
            Show more ({results.length - shown} left)
          </Button>
        )}
      </>
    );
  };

  const renderHighlightedContent = () => {
    return lines.map((line, index) => {
      const lineNumber = index + 1;
      const isHighlighted = startLine > 0 && lineNumber >= startLine && lineNumber <= endLine;
      const isFirstHighlightedLine = isHighlighted && lineNumber === startLine;
      const watch = isFirstHighlightedLine && moment?.href ? moment : undefined;
      
      return (
        <div
          key={index}
          ref={isFirstHighlightedLine ? highlightedContentRef : null}
          data-cited-line={isHighlighted ? lineNumber : undefined}
          tabIndex={isFirstHighlightedLine ? -1 : undefined}
          role={isFirstHighlightedLine ? 'group' : undefined}
          aria-label={isFirstHighlightedLine ? `${citation.source_title}, line ${lineNumber}` : undefined}
          aria-describedby={isFirstHighlightedLine ? citedTextId : undefined}
          className={isVideoPassage ? `rounded-lg border-l-4 px-3 py-3 text-base leading-7 [overflow-wrap:anywhere] ${
            isHighlighted
              ? 'border-violet-600 bg-violet-100 text-slate-950 dark:border-violet-400 dark:bg-violet-950 dark:text-violet-50'
              : 'border-transparent text-foreground'
          }` : `py-2 px-3 rounded leading-relaxed ${
            isHighlighted 
              ? 'border-l-4' 
              : 'hover:bg-gray-50'
          }`}
          style={isHighlighted && !isVideoPassage ? {
            backgroundColor: '#eadef9', 
            borderLeftColor: '#9333ea' 
          } : {}}
        >
          {watch && (
            <a
              href={watch.href}
              aria-label={`Watch${watch.label ? ` at ${watch.label}` : ''} on YouTube (opens in a new tab)`}
              target="_blank"
              rel="noopener noreferrer"
              className="mb-1 flex min-h-11 w-fit items-center gap-2 rounded-md bg-violet-700 px-3 text-sm font-semibold text-white no-underline hover:bg-violet-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 dark:focus-visible:outline-violet-300"
            >
              <i aria-hidden="true" className="fi fi-rr-play" />
              <span>Watch{watch.label && ` at ${watch.label}`}<span className="watch-platform"> on YouTube</span></span>
            </a>
          )}
          <span id={isFirstHighlightedLine ? citedTextId : undefined} className={isHighlighted ? 'font-medium' : ''}>{watch && cue ? line.slice(cue[0].length) : line}</span>
        </div>
      );
    });
  };

  return (
    <div
      className={`flex flex-col h-full overflow-hidden ${className}`}
      data-testid="source-content-viewer"
      aria-label={`${citation.source_title} source content`}
    >
      {/* Header */}
      <div className={isVideoPassage || hasParentHeading ? 'shrink-0 border-b border-border px-4 pb-3 empty:hidden' : 'p-4 border-b border-gray-200 flex-shrink-0'}>
        {!isVideoPassage && (!hasParentHeading || seekUrl) && <div className="flex items-center space-x-2 mb-2">
          {!hasParentHeading && <>
            <div className="w-6 h-6 bg-white rounded border border-gray-200 flex items-center justify-center flex-shrink-0 overflow-hidden">
              {getSourceIcon(citation.source_type)}
            </div>
            <span className="font-medium text-gray-900 truncate">{citation.source_title}</span>
          </>}
          {seekUrl && (
            <a
              href={seekUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto rounded-md border border-red-200 px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50"
            >
              Watch at {citation.timestamp_label || 'cited moment'}
            </a>
          )}
        </div>}
        {!searchingPassage && !isOpenedFromSourceList && notebookId && createSourceLearningQuestion(notebookId, citation, sourceContent, 'explain', listener) && (
          <div className={isVideoPassage || hasParentHeading ? "space-y-2" : "mt-3 space-y-2"} aria-label="Learn from this passage">
            <p className="text-sm text-muted-foreground">{isVideoPassage ? transcriptLabel : 'Highlighted passage'} · {citation.chunk_lines_from === citation.chunk_lines_to ? `Line ${citation.chunk_lines_from}` : `Lines ${citation.chunk_lines_from}–${citation.chunk_lines_to}`}</p>
            <div className="flex flex-wrap gap-2">
              {(['explain', 'practice'] as SourceLearningAction[]).map((action) => (
                <Button key={action} variant="outline" size="sm" className={isVideoPassage ? 'h-auto min-h-11 flex-1 whitespace-normal px-2 text-sm' : 'h-auto min-h-11 flex-1 whitespace-normal px-2 text-sm'} onClick={() => {
                  const request = createSourceLearningQuestion(notebookId, citation, sourceContent, action, listener);
                  if (request) queueSourceLearningQuestion(request);
                }}>
                  {action === 'explain' ? 'Explain this passage' : 'Test my understanding'}
                </Button>
              ))}
            </div>
          </div>
        )}
        {isVideoPassage && lines.length > 10 && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <input type="search" aria-label="Find words in transcript" placeholder="Find words in transcript"
              className="min-h-11 min-w-0 flex-[1_1_12rem] rounded-md border border-input bg-background px-3 text-base text-foreground"
              value={filter} onChange={e => { setFilter(e.target.value); setShown(100); }} />
            {searchingPassage && (
              <Button type="button" variant="outline" className="min-h-11" onClick={event => {
                event.currentTarget.parentElement?.querySelector('input')?.focus();
                setFilter('');
              }}>Back to citation</Button>
            )}
          </div>
        )}
      </div>

      {!isVideoPassage && citation.source_type === 'youtube' && sourceMetadata?.providerCapabilities?.seekableCitations && timestampSegments.length > 0 && (
        <div className="border-b border-gray-200 bg-red-50/60 px-4 py-3 dark:border-border dark:bg-red-950/10" data-testid="youtube-transcript-timeline">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-gray-900 dark:text-foreground">Timestamped transcript</p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {transcriptLabel} · {timestampSegments.length} segments
              </p>
            </div>
          </div>
          {timestampSegments.length > 10 && (
            <input type="search" aria-label="Find words in transcript" placeholder="Find words in transcript"
              className="mb-2 w-full rounded border bg-background px-2 py-2 text-sm text-foreground"
              value={filter} onChange={e => { setFilter(e.target.value); setShown(100); }} />
          )}
          <div key={filter} className="max-h-40 space-y-1 overflow-y-auto pr-1">
            {!matches.length && <p role="status" className="text-sm">No matching passages.</p>}
            {matches.slice(0, shown).map((segment, index) => {
              const href = youtubeMomentUrl(segment.offset);
              return (
                <a
                  key={`${segment.offset}-${index}`}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex gap-2 rounded-md border border-transparent px-2 py-1.5 text-xs hover:border-red-200 hover:bg-white dark:hover:border-red-900/50 dark:hover:bg-background"
                >
                  <span className="w-12 flex-shrink-0 font-mono text-red-600 dark:text-red-400">{formatMoment(segment.offset)}</span>
                  <span className="line-clamp-2 text-gray-700 dark:text-gray-300">{segment.text}</span>
                </a>
              );
            })}
            {matches.length > shown && (
              <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setShown(n => n + 100)}>
                Show more ({matches.length - shown} left)
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Source Guide Accordion */}
      {sourceSummary && (
        <div className="border-b border-gray-200 flex-shrink-0">
          <Accordion type="single" value={accordionValue} onValueChange={setAccordionValue} collapsible>
            <AccordionItem value="guide" className="border-0">
              <AccordionTrigger 
                className="px-4 py-3 text-sm font-medium hover:no-underline hover:bg-blue-50" 
                style={{ color: '#234776' }}
                chevronColor="#234776"
              >
                <div className="flex items-center space-x-2">
                  <svg xmlns="http://www.w3.org/2000/svg" height="16px" viewBox="0 -960 960 960" width="16px" fill="#234776">
                    <path d="M166.67-120.67 120-167.33l317.67-318L254-531l194-121-16.33-228 175 147L818-818.33l-85.67 211.66L880-432l-228.67-16.67-120.66 194L485-438.33 166.67-120.67Zm24.66-536L120-728l72-72 71.33 71.33-72 72Zm366.34 233 58-94.33 111 8.33-72-85 41.66-102.66-102.66 41.66-85-71.66L517-616.67l-94.33 59 108 26.67 27 107.33Zm171 303.67-71.34-72 71.34-71.33 71.33 72L728.67-120ZM575-576Z"/>
                  </svg>
                  <span>Source guide</span>
                </div>
              </AccordionTrigger>
              <AccordionContent className="px-4 pb-4">
                <div className="text-sm text-gray-700 space-y-4">
                  <div>
                    <h4 className="font-medium mb-2">Summary</h4>
                    <p className="leading-relaxed">{sourceSummary}</p>
                  </div>
                  
                  {/* Show URL for website sources */}
                  {citation.source_type === 'website' && sourceUrl && (
                    <div>
                      <h4 className="font-medium mb-2">URL</h4>
                      <a 
                        href={sourceUrl} 
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:text-blue-800 hover:underline break-all text-sm"
                      >
                        {sourceUrl}
                      </a>
                    </div>
                  )}
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>
      )}

      {/* Content */}
      <ScrollArea className="notebook-source-passage flex-1 h-full" ref={scrollAreaViewportRef}>
        <div className="p-4 pb-24" role="region" aria-label="Source passage" tabIndex={0}>
          <div className={isVideoPassage ? "space-y-1" : "prose prose-gray max-w-none space-y-1"}>
            {searchingPassage ? renderPassageMatches() : renderHighlightedContent()}
          </div>
        </div>
      </ScrollArea>
    </div>
  );
};

export default SourceContentViewer;
