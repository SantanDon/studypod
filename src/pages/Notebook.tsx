import { ArrowLeftIcon, CircleAlertIcon } from 'lucide-react';
import { NotebookSourceImport } from '@/components/notebook/NotebookSourceImport';
import { GuestBanner } from '@/components/auth/AuthPrompt';
import { useNotebookLayout } from '@/hooks/useNotebookLayout';
import { NotebookBookWorkspace } from '@/components/notebook/NotebookBookWorkspace';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useNotebooks } from '@/hooks/useNotebooks';
import { useAuthState } from '@/hooks/useAuthState';
import { useSources } from '@/hooks/useSources';
import { useIsDesktop } from '@/hooks/useViewport';
import { useAgentIngestion } from '@/hooks/useAgentIngestion';
import NotebookHeader from '@/components/notebook/NotebookHeader';
import SourcesSidebar from '@/components/notebook/SourcesSidebar';
import ChatArea from '@/components/notebook/ChatArea';
import MobileNotebookTabs from '@/components/notebook/MobileNotebookTabs';
import PodcastGenerationIndicator from '@/components/notebook/PodcastGenerationIndicator';
import ErrorBoundary from '@/components/ErrorBoundary';
import { Citation } from '@/types/message';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import AntigravityTelemetry from '@/components/agent/AntigravityTelemetry';

const StudioSidebar = lazy(() => import('@/components/notebook/StudioSidebar'));
const DocumentsPanel = lazy(() => import('@/components/notebook/DocumentsPanel'));

const StudioLoading = () => (
  <div className="flex h-full w-full items-center justify-center bg-background text-sm text-muted-foreground">
    <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
    Loading Studio…
  </div>
);

const Notebook = () => {
  const { id: notebookId } = useParams();
  const { notebooks, isLoading } = useNotebooks();
  const { isGuest } = useAuthState();
  const { sources } = useSources(notebookId);
  const [selectedCitation, setSelectedCitation] = useState<Citation | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [documentWorkspaceOpen, setDocumentWorkspaceOpen] = useState(false);
  const [initialDocumentId, setInitialDocumentId] = useState<string | null>(null);
  const isDesktop = useNotebookLayout(useIsDesktop());
  const { isIngesting, ingestionStatus } = useAgentIngestion(notebookId);

  const notebook = notebooks?.find((n: { id: string }) => n.id === notebookId);
  const hasSource = sources && sources.length > 0;
  const isSourceDocumentOpen = !!selectedCitation;

  const handleCitationClick = (citation: Citation) => {
    setSelectedCitation(citation);
    setActiveSourceId(citation.source_id);
  };

  const handleCitationClose = () => {
    setSelectedCitation(null);
  };

  const handleActiveSourceChange = (sourceId: string | null) => {
    setActiveSourceId(sourceId);
  };


  useEffect(() => {
    const openDocuments = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId?: string }>).detail;
      setInitialDocumentId(detail?.documentId || null);
      setDocumentWorkspaceOpen(true);
    };
    window.addEventListener('studypod:open-document', openDocuments);
    return () => window.removeEventListener('studypod:open-document', openDocuments);
  }, []);

  if (isLoading) {
    return (
      <main className="h-screen w-screen flex flex-col items-center justify-center bg-background text-foreground space-y-4">
        <div className="w-12 h-12 rounded-full border-4 border-primary border-t-transparent animate-spin"></div>
        <p className="text-muted-foreground text-sm animate-pulse">Loading notebook...</p>
      </main>
    );
  }

  if (!notebook) {
    return (
      <main className="h-screen w-screen flex flex-col items-center justify-center bg-background text-foreground px-4 text-center">
        <div className="max-w-md p-8 rounded-2xl bg-card border border-border shadow-xl backdrop-blur-md flex flex-col items-center space-y-6 animate-in fade-in zoom-in-95 duration-200">
          <div className="w-16 h-16 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mb-2">
            <CircleAlertIcon aria-hidden="true" size="1em" className="text-3xl" />
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">Notebook unavailable</h1>
          <p className="text-muted-foreground text-sm max-w-xs leading-relaxed">
            {isGuest
              ? 'Sign in to see a saved notebook. For a guest notebook, use the browser where you created it.'
              : 'Check that you’re using the right account and notebook link.'}
          </p>
          {isGuest && notebookId && (
            <Link className="inline-flex min-h-11 items-center px-4 font-medium underline underline-offset-4"
              to={`/auth?mode=cloud-login&returnTo=${encodeURIComponent('/notebook/' + encodeURIComponent(notebookId))}`}>
              Sign in
            </Link>
          )}
          <Link
            to="/"
            className="inline-flex items-center justify-center px-6 py-2.5 rounded-xl bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 active:scale-95 transition-all shadow-md"
          >
            <ArrowLeftIcon aria-hidden="true" size="1em" className="mr-2" />
            Return to Dashboard
          </Link>
        </div>
      </main>
    );
  }

  return (
    <NotebookSourceImport notebookId={notebookId}>
    <div className="h-dvh bg-background flex flex-col overflow-hidden text-foreground" data-notebook-view>
      <GuestBanner />
      <NotebookHeader 
        title={notebook?.title || 'Untitled Notebook'} 
        notebookId={notebookId} 
      />
      
      <main aria-label="Notebook workspace" className="flex flex-1 min-h-0 flex-col">
        {/* Global podcast generation indicator */}
        <PodcastGenerationIndicator />

        {/* Agent Ingestion indicator */}
        {isIngesting && (
           <div className="bg-primary/10 text-primary py-2 px-4 flex items-center justify-center text-sm font-medium border-b border-primary/20 z-50">
             <div className="w-4 h-4 rounded-full border-2 border-primary border-t-transparent animate-spin mr-2"></div>
             {ingestionStatus || 'Processing files from Agent Dropbox...'}
           </div>
        )}

        <NotebookBookWorkspace key={notebookId} notebookId={notebookId!}>
        {documentWorkspaceOpen && notebookId ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            <Suspense fallback={<StudioLoading />}>
              <DocumentsPanel
                notebookId={notebookId}
                activeSourceId={activeSourceId}
                initialDocumentId={initialDocumentId}
                onClose={() => {
                  setDocumentWorkspaceOpen(false);
                  setInitialDocumentId(null);
                }}
              />
            </Suspense>
          </div>
        ) : isDesktop ? (
          // Desktop layout (3-column resizable)
          <div className="flex-1 flex overflow-hidden">
            <ResizablePanelGroup direction="horizontal">
              <ResizablePanel
                defaultSize={isSourceDocumentOpen ? 35 : 25}
                id="notebook-sources"
                minSize={15}
                className="flex flex-col"
              >
                <ErrorBoundary
                  variant="component"
                  title="Sources Error"
                  message="Failed to load sources. Please try again."
                  showHomeButton={false}
                >
                  <SourcesSidebar
                    hasSource={hasSource || false}
                    notebookId={notebookId}
                    selectedCitation={selectedCitation}
                    onCitationClose={handleCitationClose}
                    setSelectedCitation={setSelectedCitation}
                    activeSourceId={activeSourceId}
                    onActiveSourceChange={handleActiveSourceChange}
                  />
                </ErrorBoundary>
              </ResizablePanel>

              <ResizableHandle aria-label='Resize sources panel' withHandle className="w-1.5 bg-gray-100/50 hover:bg-primary/30 transition-colors" />

              <ResizablePanel
                defaultSize={isSourceDocumentOpen ? 35 : 45}
                id="notebook-chat"
                minSize={25}
                className="flex flex-col"
              >
                <ErrorBoundary
                  variant="component"
                  title="Chat Error"
                  message="Failed to load chat. Please try again."
                  showHomeButton={false}
                >
                  <ChatArea
                    hasSource={hasSource || false}
                    notebookId={notebookId}
                    notebook={notebook}
                    activeSourceId={activeSourceId}
                    onCitationClick={handleCitationClick}
                  />
                </ErrorBoundary>
              </ResizablePanel>

              <ResizableHandle aria-label='Resize Studio panel' withHandle className="w-1.5 bg-gray-100/50 hover:bg-primary/30 transition-colors" />

              <ResizablePanel
                defaultSize={30}
                id="notebook-studio"
                minSize={20}
                className="flex flex-col"
              >
                <ErrorBoundary
                  variant="component"
                  title="Studio Error"
                  message="Failed to load studio. Please try again."
                  showHomeButton={false}
                >
                  <Suspense fallback={<StudioLoading />}>
                    <StudioSidebar
                      notebookId={notebookId}
                      onCitationClick={handleCitationClick}
                      activeSourceId={activeSourceId}
                    />
                  </Suspense>
                </ErrorBoundary>
              </ResizablePanel>
            </ResizablePanelGroup>
          </div>
        ) : (
          // Mobile/Tablet layout (tabs)
          <ErrorBoundary
            variant="component"
            title="Content Error"
            message="Failed to load notebook content. Please try again."
          >
            <MobileNotebookTabs
              hasSource={hasSource || false}
              notebookId={notebookId}
              notebook={notebook}
              selectedCitation={selectedCitation}
              onCitationClose={handleCitationClose}
              setSelectedCitation={setSelectedCitation}
              onCitationClick={handleCitationClick}
              activeSourceId={activeSourceId}
              onActiveSourceChange={handleActiveSourceChange}
            />
          </ErrorBoundary>
        )}

        </NotebookBookWorkspace>
      </main>
      <AntigravityTelemetry notebookId={notebookId} />
    </div>
    </NotebookSourceImport>
  );
};

export default Notebook;
