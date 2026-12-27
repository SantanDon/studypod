import { BookWorkspace } from './NotebookBookWorkspace';
import './MobileNotebookTabs.css';
import { OPEN_STUDIO_AUDIO_EVENT } from '@/lib/audio/studioAudioCommands';

import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
// import { FileText, MessageCircle, NotebookPen } from 'lucide-react'; // Removed Lucide imports
import SourcesSidebar from './SourcesSidebar';
import ChatArea from './ChatArea';
import { Citation } from '@/types/message';
import { SOURCE_LEARNING_QUESTION_EVENT, type SourceLearningQuestionRequest } from '@/lib/sources/sourceLearningQuestion';
import {
  AUDIO_LISTENING_QUESTION_EVENT,
  type AudioListeningQuestionRequest,
} from '@/lib/audio/listeningQuestion';

const StudioSidebar = lazy(() => import('./StudioSidebar'));

// Studio unmounts while reading. Wait for its saved episode without keeping
// a player alive or taking focus back once the listener has moved on.
function restoreEpisodePassage(panel: HTMLElement, tab: HTMLElement, key: string) {
  const restore = () => {
    if (document.activeElement !== tab) return true;
    const button = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-podcast-passage]'))
      .find(item => item.dataset.podcastPassage === key);
    if (!button) return false;
    const disclosure = button.closest('details');
    if (disclosure) disclosure.open = true;
    button.focus();
    return true;
  };
  if (restore()) return;
  const observer = new MutationObserver(() => { if (restore()) stop(); });
  const timeout = window.setTimeout(stop, 5000);
  function stop() {
    observer.disconnect();
    window.clearTimeout(timeout);
    tab.removeEventListener('blur', stop);
  }
  tab.addEventListener('blur', stop);
  observer.observe(panel, { childList: true, subtree: true });
  return stop;
}

const StudioLoading = () => (
  <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">
    <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
    Loading Studio…
  </div>
);

interface MobileNotebookTabsProps {
  hasSource: boolean;
  notebookId?: string;
  notebook?: {
    id: string;
    title: string;
    description?: string;
    generation_status?: string;
    icon?: string;
    example_questions?: string[];
  } | null;
  selectedCitation?: Citation | null;
  onCitationClose?: () => void;
  setSelectedCitation?: (citation: Citation | null) => void;
  onCitationClick?: (citation: Citation) => void;
  activeSourceId?: string | null;
  onActiveSourceChange?: (sourceId: string | null) => void;
}

const MobileNotebookTabs = ({
  hasSource,
  notebookId,
  notebook,
  selectedCitation,
  onCitationClose,
  setSelectedCitation,
  onCitationClick,
  activeSourceId,
  onActiveSourceChange,
}: MobileNotebookTabsProps) => {
  const workspace = useContext(BookWorkspace);
  const [activeTab, setActiveTab] = useState(() => workspace?.active === 'audiobook' || new URLSearchParams(window.location.search).get('view') === 'studio' ? 'studio' : 'chat');
  const [citationOrigin, setCitationOrigin] = useState<'chat' | 'studio' | null>(null);
  const citationTriggerRef = useRef<HTMLElement | string | null>(null);
  const pendingReturn = useRef<'chat' | 'studio' | null>(null);
  const chatTabRef = useRef<HTMLButtonElement>(null);
  const studioTabRef = useRef<HTMLButtonElement>(null);
  const studioPanelRef = useRef<HTMLDivElement>(null);

  const openCitation = (citation: Citation, origin: 'chat' | 'studio') => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    citationTriggerRef.current = origin === 'studio' ? trigger?.dataset.podcastPassage ?? trigger : trigger;
    setCitationOrigin(origin);
    onCitationClick?.(citation);
    setActiveTab('sources');
  };

  const closeCitation = () => {
    setCitationOrigin(null);
    onCitationClose?.();
  };

  const returnToCitationOrigin = () => {
    if (citationOrigin) {
      pendingReturn.current = citationOrigin;
      setActiveTab(citationOrigin);
    }
    setCitationOrigin(null);
  };

  useEffect(() => {
    const origin = pendingReturn.current;
    if (!origin) return;
    if (origin !== activeTab) {
      pendingReturn.current = null;
      return;
    }
    let stop: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      pendingReturn.current = null;
      const trigger = citationTriggerRef.current;
      citationTriggerRef.current = null;
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.closest('[data-state="inactive"]')) {
        trigger.focus();
        return;
      }
      const tab = (origin === 'chat' ? chatTabRef : studioTabRef).current;
      tab?.focus();
      if (origin === 'studio' && typeof trigger === 'string' && tab && studioPanelRef.current) {
        stop = restoreEpisodePassage(studioPanelRef.current, tab, trigger);
      }
    });
    return () => { cancelAnimationFrame(frame); stop?.(); };
  }, [activeTab]);

  useEffect(() => {
    const onAudioQuestion = (event: Event) => {
      const request = (event as CustomEvent<AudioListeningQuestionRequest>).detail;
      if (request?.notebookId === notebookId) setActiveTab('chat');
    };
    const onAudioTool = (event: Event) => {
      if ((event as CustomEvent<{ notebookId?: string }>).detail?.notebookId === notebookId) setActiveTab('studio');
    };
    const onLearningQuestion = (event: Event) => {
      const request = (event as CustomEvent<SourceLearningQuestionRequest>).detail;
      if (request?.notebookId === notebookId) setActiveTab('chat');
    };
    window.addEventListener(SOURCE_LEARNING_QUESTION_EVENT, onLearningQuestion);
    window.addEventListener(AUDIO_LISTENING_QUESTION_EVENT, onAudioQuestion);
    window.addEventListener(OPEN_STUDIO_AUDIO_EVENT, onAudioTool);
    return () => {
      window.removeEventListener(SOURCE_LEARNING_QUESTION_EVENT, onLearningQuestion);
      window.removeEventListener(AUDIO_LISTENING_QUESTION_EVENT, onAudioQuestion);
      window.removeEventListener(OPEN_STUDIO_AUDIO_EVENT, onAudioTool);
    };
  }, [notebookId]);
  return (
    <Tabs
      value={activeTab}
      onValueChange={setActiveTab}
      data-reading-passage={activeTab === 'sources' && !!selectedCitation && !!citationOrigin || undefined}
      className="mobile-notebook-tabs flex-1 flex flex-col overflow-hidden"
    >
      <TabsList className="grid w-full grid-cols-3 bg-gray-100 dark:bg-muted p-1 h-[54px] rounded-none border-b border-gray-200 dark:border-border">
        <TabsTrigger 
          value="sources" 
          className="flex min-h-11 items-center gap-1.5 text-sm data-[state=active]:bg-white dark:data-[state=active]:bg-background data-[state=active]:shadow-sm"
        >
          <i aria-hidden="true" className="fi fi-rr-file h-4 w-4"></i>
          <span className="text-sm">Sources</span>
        </TabsTrigger>
        <TabsTrigger 
          ref={chatTabRef}
          value="chat" 
          className="flex min-h-11 items-center gap-1.5 text-sm data-[state=active]:bg-white dark:data-[state=active]:bg-background data-[state=active]:shadow-sm"
        >
          <i aria-hidden="true" className="fi fi-rr-comment h-4 w-4"></i>
          <span className="text-sm">Chat</span>
        </TabsTrigger>
        <TabsTrigger 
          ref={studioTabRef}
          value="studio" 
          className="flex min-h-11 items-center gap-1.5 text-sm data-[state=active]:bg-white dark:data-[state=active]:bg-background data-[state=active]:shadow-sm"
          data-testid="mobile-studio-tab"
        >
          <i aria-hidden="true" className="fi fi-rr-notebook h-4 w-4"></i>
          <span className="text-sm">Studio</span>
        </TabsTrigger>
      </TabsList>

      <TabsContent value="sources" className="flex-1 overflow-hidden mt-0">
        <SourcesSidebar
          hasSource={hasSource}
          notebookId={notebookId}
          selectedCitation={selectedCitation}
          onCitationClose={closeCitation}
          setSelectedCitation={setSelectedCitation}
          activeSourceId={activeSourceId}
          onActiveSourceChange={onActiveSourceChange}
          returnToCitationOrigin={selectedCitation && citationOrigin ? citationOrigin : null}
          onReturnToCitationOrigin={returnToCitationOrigin}
        />
      </TabsContent>

      <TabsContent value="chat" forceMount className="flex-1 overflow-hidden mt-0 data-[state=inactive]:hidden">
        <ChatArea 
          hasSource={hasSource}
          notebookId={notebookId}
          notebook={notebook}
          activeSourceId={activeSourceId}
          onCitationClick={(citation) => openCitation(citation, 'chat')}
        />
      </TabsContent>

      <TabsContent ref={studioPanelRef} value="studio" className="flex-1 overflow-hidden mt-0">
        <Suspense fallback={<StudioLoading />}>
          <StudioSidebar
            notebookId={notebookId}
            onCitationClick={(citation) => openCitation(citation, 'studio')}
            activeSourceId={activeSourceId}
          />
        </Suspense>
      </TabsContent>
    </Tabs>
  );
};

export default MobileNotebookTabs;
