import { StudyIcon } from "@/components/StudyIcon";
import { BookWorkspace } from './NotebookBookWorkspace';
import { useStudioAudioCommands } from '@/lib/audio/studioAudioCommands';
import { isSourceUsableForGroundedChat } from '@/lib/sources/sourceProcessing';
import React from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useStudioSidebar } from './hooks/useStudioSidebar';
import NoteEditor from './NoteEditor';
import PodcastView from './PodcastView';
import FlashcardDeckComponent from './FlashcardDeck';
import ConceptMapView from './ConceptMapView';
import SourceComparisonView from './SourceComparisonView';
import QuizSelector from './QuizSelector';
import QuizView from './QuizView';
import QuizResults from './QuizResults';
import { Citation } from '@/types/message';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { FEATURE_FLAGS } from '@/config/featureFlags';
import SignalQueuePanel from './SignalQueuePanel';
import ResearchGoalsPanel from './ResearchGoalsPanel';
import AgentMissionPanel from './AgentMissionPanel';
import TaskPulse from './TaskPulse';
import {
  Bot,
  Brain,
  ChevronDown,
  FileText,
  GitCompare,
  Layers3,
  Network,
  NotebookPen,
  Target,
  LoaderCircleIcon,
  TrashIcon,
} from 'lucide-react';


const AudiobookView = React.lazy(() => import('./AudiobookView'));

interface StudioSidebarProps {
  notebookId?: string;
  isExpanded?: boolean;
  onCitationClick?: (citation: Citation) => void;
  activeSourceId?: string | null;
}

type StudioIcon = React.ComponentType<{ className?: string }>;

interface StudioSectionHeadingProps {
  title: string;
  description?: string;
}

const StudioSectionHeading = ({ title, description }: StudioSectionHeadingProps) => (
  <div className="px-1">
    <h3 className="text-sm font-semibold tracking-tight text-foreground">
      {title}
    </h3>
    {description && <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>}
  </div>
);

interface StudioToolTriggerProps {
  icon: StudioIcon;
  title: string;
  description: string;
  open: boolean;
  badge?: string;
}

const StudioToolTrigger = ({
  icon: Icon,
  title,
  description,
  open,
  badge,
}: StudioToolTriggerProps) => (
  <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 rounded-xl border border-border/80 bg-card px-3 py-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/45 text-muted-foreground transition-colors group-hover:text-foreground">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">{title}</span>
          {badge && (
            <span className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {badge}
            </span>
          )}
        </div>
        <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">
          {description}
        </span>
      </div>
    </div>
    <ChevronDown
      className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
      aria-hidden="true"
    />
  </CollapsibleTrigger>
);

interface StudioActionCardProps {
  icon: StudioIcon;
  title: string;
  description: string;
  onClick: () => void;
  testId: string;
  badge?: string;
  actionLabel?: string;
}

const StudioActionCard = ({
  icon: Icon,
  title,
  description,
  onClick,
  testId,
  badge,
  actionLabel = 'Open',
}: StudioActionCardProps) => (
  <button
    type="button"
    onClick={onClick}
    data-testid={testId}
    className="group flex w-full items-center gap-3 rounded-xl border border-border/80 bg-card px-3 py-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  >
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/45 text-muted-foreground transition-colors group-hover:text-foreground">
      <Icon className="h-4 w-4" />
    </div>
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        {badge && (
          <span className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {badge}
          </span>
        )}
      </div>
      <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">
        {description}
      </span>
    </div>
    <span className="shrink-0 text-xs font-semibold text-muted-foreground transition-colors group-hover:text-foreground">
      {actionLabel}
    </span>
  </button>
);

const StudioSidebar = ({
  notebookId,
  onCitationClick,
  activeSourceId
}: StudioSidebarProps) => {
  const {
    state, data, flags, misc, handlers
  } = useStudioSidebar(notebookId);

  const {
    editingNote, isQuizSectionOpen, setIsQuizSectionOpen,
    isFlashcardSectionOpen, setIsFlashcardSectionOpen,
    isConceptMapSectionOpen, setIsConceptMapSectionOpen,
    isComparisonOpen, setIsComparisonOpen, showQuizResults
  } = state;

  const [isSignalQueueSectionOpen, setIsSignalQueueSectionOpen] = React.useState(false);
  const [isResearchGoalsSectionOpen, setIsResearchGoalsSectionOpen] = React.useState(false);
  const [isAgentMissionsSectionOpen, setIsAgentMissionsSectionOpen] = React.useState(false);
  const [isComparisonSectionOpen, setIsComparisonSectionOpen] = React.useState(false);
  const workspace = React.useContext(BookWorkspace);
  const [localWorkspace, selectLocal] = React.useState<'studio' | 'audiobook'>('studio');
  const activeWorkspace = workspace?.active ?? localWorkspace;
  const setActiveWorkspace = workspace?.select ?? selectLocal;

  const { notes, sources, usableSources, sourcesLoading, sourcesFetching, sourcesError, retrySources, installedModels, conceptMaps, currentSession, savedQuizzes, quizHistory } = data;
  const sourceCount = sources?.length ?? 0;
  const usableSourceCount = usableSources.length;
  const sourceReadiness = (() => {
    if (sourcesError) return {
      label: sourceCount > 0 ? 'Source check needs retry' : 'Sources unavailable',
      detail: sourceCount > 0
        ? 'Showing the last loaded list. Retry to confirm what is ready.'
        : 'Retry loading sources to check audio readiness.',
    };
    if (sourcesLoading && sourceCount === 0) return {
      label: 'Checking sources',
      detail: 'Audio readiness will appear when sources finish loading.',
    };
    if (sourceCount === 0) return {
      label: 'No sources yet',
      detail: 'Add a source to create audio and study tools from its contents.',
    };
    if (usableSourceCount === 0 && sources?.some(isSourceUsableForGroundedChat)) return {
      label: 'Ready for chat',
      detail: 'Indexing for new audio and study tools. Saved audio still plays.',
    };
    if (usableSourceCount === 0) return {
      label: 'Source needed',
      detail: 'Check Sources for missing text before creating new audio or study tools.',
    };
    return {
      label: `${usableSourceCount} of ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'} ready`,
      detail: usableSourceCount < sourceCount ? "Sources that aren’t ready are skipped." : "",
    };
  })();
  const hasOnlyTweets = sources && sources.length > 0 && sources.every(s => s.type === 'tweet');
  const { isLoading, isCreating, isUpdating, isDeleting, isGenerating, isGeneratingMap, isDeletingMap, isEditingMode, isQuizActive, isQuizCompleted, isCompleting } = flags;
  const { generationError, generatingProgress, completionError, noteError, quizzesError, historyError, mapLoadError, mapMutationError } = misc;
  const audioCommand = useStudioAudioCommands((store) => notebookId ? store.requests[notebookId] : undefined);
  React.useEffect(() => {
    if (!notebookId || audioCommand?.phase !== 'queued') return;
    if (isEditingMode || isQuizActive) {
      const command = useStudioAudioCommands.getState().claim(notebookId, audioCommand.kind);
      if (command) useStudioAudioCommands.getState().finish(notebookId, command.id, false, 'Close the current Studio editor or quiz before opening an audio task. Your work was not changed.');
      return;
    }
    setActiveWorkspace(audioCommand.kind === 'audiobook' ? 'audiobook' : 'studio');
  }, [notebookId, audioCommand, isEditingMode, isQuizActive]);
  const {
    handleGenerateConceptMap, handleCreateNote, handleEditNote, handleSaveNote, handleDeleteNote, handleCancel,
    handleStartQuiz, handleQuizComplete, handleQuizRetry, handleQuizClose,
    handleOpenSavedQuiz, handleOpenQuizAttempt,
    answerQuestion, nextQuestion, getPreviewText, getCurrentQuestion, getProgress, deleteMap
  } = handlers;


  if (isEditingMode) {
    return (
      <div className="w-full bg-gray-50 dark:bg-background border-l border-gray-200 dark:border-border flex flex-col h-full overflow-hidden">
        <NoteEditor 
          note={editingNote || undefined} 
          onSave={handleSaveNote} 
          onDelete={editingNote ? handleDeleteNote : undefined} 
          onCancel={handleCancel} 
          isLoading={isCreating || isUpdating || isDeleting}
          error={noteError}
          onCitationClick={onCitationClick} 
        />
      </div>
    );
  }

  if (isQuizActive && currentSession) {
    const currentQuestion = getCurrentQuestion();
    const progress = getProgress();
    
    if (currentQuestion) {
      return (
        <div className="w-full bg-gray-50 dark:bg-background border-l border-gray-200 dark:border-border flex flex-col h-full overflow-hidden">
          <QuizView
            question={currentQuestion}
            questionNumber={progress.current}
            totalQuestions={progress.total}
            onAnswer={answerQuestion}
            onNext={nextQuestion}
            onComplete={handleQuizComplete}
            onCancel={handleQuizClose}
            isLastQuestion={progress.current === progress.total}
            isCompleting={isCompleting}
            completionError={completionError}
          />
        </div>
      );
    }
  }

  if ((isQuizCompleted || showQuizResults) && currentSession) {
    return (
      <div className="w-full bg-gray-50 dark:bg-background border-l border-gray-200 dark:border-border flex flex-col h-full overflow-hidden">
        <QuizResults
          quiz={currentSession.quiz}
          results={currentSession.results}
          onRetry={handleQuizRetry}
          onClose={handleQuizClose}
        />
      </div>
    );
  }

  if (isComparisonOpen) {
    return (
      <div className="w-full bg-gray-50 dark:bg-background border-l border-gray-200 dark:border-border flex flex-col h-full overflow-hidden">
        <SourceComparisonView
          sources={usableSources}
          notebookId={notebookId || ''}
          onClose={() => setIsComparisonOpen(false)}
        />
      </div>
    );
  }

  const sortedNotes = notes ? [...notes].sort((a, b) => new Date(b.updated_at || b.updatedAt).getTime() - new Date(a.updated_at || a.updatedAt).getTime()) : [];

  if (activeWorkspace === 'audiobook' && notebookId) {
    if (workspace) return <div className="h-full w-full overflow-hidden border-l border-border bg-background" ref={workspace.attach} />;
    return (
      <div className="flex h-full w-full flex-col overflow-hidden border-l border-border bg-background">
        <React.Suspense fallback={<p role="status" className="p-4 text-sm">Loading audiobook studio…</p>}>
          <AudiobookView notebookId={notebookId} onClose={() => setActiveWorkspace('studio')} />
        </React.Suspense>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden border-l border-border bg-background">
      <div className="flex min-h-[48px] md:min-h-[68px] flex-shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-4 py-1 md:py-3">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">Studio</h2>
        <p className="text-sm font-medium leading-5 text-muted-foreground">{sourceReadiness.label}</p>
        {sourceReadiness.detail && <p className="w-full text-sm leading-5 text-muted-foreground">{sourceReadiness.detail}</p>}
        {hasOnlyTweets && (
          <span className="shrink-0 rounded-full border border-border bg-muted/45 px-2 py-1 text-xs font-medium text-muted-foreground">
            Bookmark mode
          </span>
        )}
      </div>

      {sourcesError && (
        <div role="alert" className="mx-4 mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100">
          <p>{sourceCount > 0 ? 'Could not refresh sources. Showing the last loaded list.' : 'Could not load sources. Studio cannot check what is ready yet.'}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" disabled={sourcesFetching} onClick={() => void retrySources()}>
            {sourcesFetching ? 'Retrying…' : 'Retry loading sources'}
          </Button>
        </div>
      )}
      <ScrollArea className="flex-1">
        <div className="studypod-studio-sections space-y-8 px-4 pb-4 pt-1.5 md:pt-4">
          {notebookId && (
            <section className="studypod-audio-studio space-y-3" aria-label="Audio studio">
              <div className="space-y-1 md:space-y-3" data-testid="audio-overview-studio-card">
                <div className={hasOnlyTweets ? "" : "grid grid-cols-2 gap-1 rounded-xl border bg-muted/60 p-1"}>
                  <h3 className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-background px-1 text-sm font-semibold text-foreground shadow-sm">
                    <StudyIcon kind="podcast" decorative />
                    Podcast
                  </h3>
                  {!hasOnlyTweets && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-11 gap-2 whitespace-normal rounded-lg px-1 text-sm text-foreground hover:bg-background/80"
                      onClick={() => setActiveWorkspace('audiobook')}
                      data-testid="audiobook-studio-card"
                      title="Narrate a book on this device, chapter by chapter"
                    >
                      <StudyIcon kind="audiobook" className="size-5" decorative />
                      <span>Audiobook</span>
                      <span className="sr-only">Local beta. Narrate a book you own or a public domain book, chapter by chapter.</span>
                    </Button>
                  )}
                </div>
                <PodcastView notebookId={notebookId} onOpenSource={onCitationClick} />
              </div>
            </section>
          )}

          <section className="space-y-3" aria-label="Create from sources">
            <StudioSectionHeading title="Create from sources" />

            <StudioActionCard
              icon={FileText}
              title="Documents"
              description="Draft and export a document from your sources."
              onClick={() => window.dispatchEvent(new CustomEvent('studypod:open-document'))}
              testId="open-document-workspace"
            />

          </section>

          <section className="space-y-3" aria-label="Notes">
            <StudioSectionHeading title="Notes" />

            <Button
              onClick={handleCreateNote}
              variant="outline"
              className="w-full justify-start rounded-xl border-border bg-card text-foreground hover:bg-muted/45"
            >
              <NotebookPen className="mr-2 h-4 w-4" />
              Add note
            </Button>

            {isLoading ? (
              <div className="rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
                <LoaderCircleIcon aria-hidden="true" size="1em" className="mb-2 block animate-spin text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Syncing notes...</p>
              </div>
            ) : sortedNotes.length > 0 ? (
              <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                {sortedNotes.map((note) => (
                  <button
                    type="button"
                    key={note.id}
                    className="group w-full rounded-xl border border-border bg-card p-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/35"
                    onClick={() => handleEditNote(note)}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h4 className="max-w-[70%] truncate text-xs font-semibold text-foreground">
                        {note.title || 'Untitled Note'}
                      </h4>
                      <span className="text-xs text-muted-foreground">
                        {new Date(note.updated_at || note.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {getPreviewText(note)}
                    </p>
                  </button>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border bg-card/60 p-6 text-center">
                <p className="text-xs text-muted-foreground">No notes yet. Add one when an idea is worth keeping.</p>
              </div>
            )}
          </section>

          <TaskPulse notebookId={notebookId} />

          <section className="space-y-3" aria-label="Research workflows">
            <StudioSectionHeading
              title="Research workflows"
              description="Set research goals, compare sources, or ask an agent to investigate."
            />

            {FEATURE_FLAGS.SIGNAL_QUEUE_VISIBLE && (
              <Collapsible open={isSignalQueueSectionOpen} onOpenChange={setIsSignalQueueSectionOpen}>
                <StudioToolTrigger
                  icon={Network}
                  title="Signal Queue"
                  description="Review queued findings before they enter the notebook."
                  open={isSignalQueueSectionOpen}
                />
                <CollapsibleContent className="pt-2">
                  <div className="max-h-[500px] overflow-y-auto pr-1">
                    <SignalQueuePanel notebookId={notebookId} />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}

            <Collapsible open={isResearchGoalsSectionOpen} onOpenChange={setIsResearchGoalsSectionOpen}>
              <StudioToolTrigger
                icon={Target}
                title="Research Goals"
                description="Set questions for the notebook to investigate."
                open={isResearchGoalsSectionOpen}
              />
              <CollapsibleContent className="pt-2">
                <div className="max-h-[360px] overflow-y-auto pr-1">
                  {notebookId && (
                    <ResearchGoalsPanel notebookId={notebookId} activeSourceId={activeSourceId ?? null} />
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>

            <Collapsible open={isAgentMissionsSectionOpen} onOpenChange={setIsAgentMissionsSectionOpen}>
              <StudioToolTrigger
                icon={Bot}
                title="Agent Missions"
                description="Give StudyPod a research task using this notebook's sources."
                open={isAgentMissionsSectionOpen}
                badge="Agent"
              />
              <CollapsibleContent className="pt-2">
                <div className="max-h-[520px] overflow-y-auto pr-1">
                  {notebookId && <AgentMissionPanel notebookId={notebookId} />}
                </div>
              </CollapsibleContent>
            </Collapsible>

              <Collapsible open={isComparisonSectionOpen} onOpenChange={setIsComparisonSectionOpen}>
                <StudioToolTrigger
                  icon={GitCompare}
                  title="Compare Sources"
                  description="See where sources agree, differ, or leave questions unanswered."
                  open={isComparisonSectionOpen}
                />
                <CollapsibleContent className="pt-2">
                  <div className="rounded-xl border border-border bg-card p-3">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => setIsComparisonOpen(true)}
                      disabled={usableSourceCount < 2}
                    >
                      <GitCompare className="mr-2 h-4 w-4" />
                      Open comparison
                    </Button>
                    {usableSourceCount < 2 && (
                      <p className="mt-2 text-center text-xs text-muted-foreground">
                        Add or finish processing at least two sources to compare evidence.
                      </p>
                    )}
                  </div>
                </CollapsibleContent>
              </Collapsible>
          </section>

          <section className="space-y-3" aria-label="Study and review">
            <StudioSectionHeading
              title="Study and review"
              description="Test recall and explore relationships after the source material is ready."
            />

              <Collapsible open={isQuizSectionOpen} onOpenChange={setIsQuizSectionOpen}>
                <StudioToolTrigger
                  icon={Brain}
                  title="Quiz"
                  description="Generate a focused quiz from notebook sources."
                  open={isQuizSectionOpen}
                />
                <CollapsibleContent className="pt-2">
                  {notebookId && usableSourceCount > 0 ? (
                    <QuizSelector
                      onStart={handleStartQuiz}
                      isGenerating={isGenerating}
                      error={generationError}
                      sourcesCount={usableSourceCount}
                      availableModels={installedModels || []}
                    />
                  ) : (
                    <div className="rounded-xl border border-dashed border-border bg-card/60 p-6 text-center">
                      <p className="text-xs text-muted-foreground">Add a source or wait for processing to finish before generating a quiz.</p>
                    </div>
                  )}
                  {(quizzesError || historyError) && <p role="alert" className="p-3 text-sm text-destructive">{quizzesError || historyError}</p>}
                  {(flags.isLoadingQuizzes || flags.isLoadingHistory) && <p role="status" className="p-3 text-xs text-muted-foreground">Loading saved quizzes…</p>}
                  {savedQuizzes.length > 0 && (
                    <div className="space-y-2 p-3" aria-label="Saved quizzes">
                      <h4 className="text-xs font-semibold">Saved quizzes</h4>
                      {savedQuizzes.map(quiz => <Button key={quiz.id} variant="outline" className="h-auto w-full justify-start whitespace-normal text-left" onClick={() => handleOpenSavedQuiz(quiz)}>Retake {quiz.title}</Button>)}
                    </div>
                  )}
                  {quizHistory.length > 0 && (
                    <div className="space-y-2 p-3" aria-label="Quiz history">
                      <h4 className="text-xs font-semibold">Quiz history</h4>
                      {quizHistory.map(attempt => <Button key={attempt.id || `${attempt.quizId}:${attempt.completedAt}`} variant="outline" className="h-auto w-full justify-start whitespace-normal text-left" disabled={!attempt.results || !savedQuizzes.some(quiz => quiz.id === attempt.quizId)} onClick={() => handleOpenQuizAttempt(attempt)}>View results: {attempt.title} · {attempt.score}%</Button>)}
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>

              <Collapsible open={isFlashcardSectionOpen} onOpenChange={setIsFlashcardSectionOpen}>
                <StudioToolTrigger
                  icon={Layers3}
                  title="Flashcards"
                  description="Build a deck for active recall and review."
                  open={isFlashcardSectionOpen}
                />
                <CollapsibleContent className="pt-2">
                  {notebookId && <FlashcardDeckComponent notebookId={notebookId} />}
                </CollapsibleContent>
              </Collapsible>

            <Collapsible open={isConceptMapSectionOpen} onOpenChange={setIsConceptMapSectionOpen}>
              <StudioToolTrigger
                icon={Network}
                title="Concept Map"
                description="See how notebook ideas, claims, and evidence connect."
                open={isConceptMapSectionOpen}
              />
              <CollapsibleContent className="pt-2">
                {notebookId && (
                  <div className="space-y-3 rounded-xl border border-border bg-card p-3">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={handleGenerateConceptMap}
                      disabled={isGeneratingMap || usableSourceCount === 0}
                    >
                      {isGeneratingMap ? (
                        <>
                          <LoaderCircleIcon aria-hidden="true" size="1em" className="mr-2 animate-spin" />
                          {generatingProgress || 'Generating...'}
                        </>
                      ) : (
                        <>
                          <Network className="mr-2 h-4 w-4" />
                          Generate map
                        </>
                      )}
                    </Button>

                    {(mapLoadError || mapMutationError) && (
                      <p role="alert" className="text-sm text-destructive">{String(mapLoadError || mapMutationError)}</p>
                    )}
                    {conceptMaps.length > 0 && (
                      <div className="space-y-2">
                        {conceptMaps.map((map) => (
                          <Card key={map.id} className="border-border bg-background p-3 shadow-none">
                            <div className="mb-3 flex items-center justify-between gap-3">
                              <span className="truncate text-xs font-medium text-foreground">{map.title}</span>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                                onClick={() => deleteMap(map.id)}
                                disabled={isDeletingMap}
                                aria-label={'Delete ' + map.title}
                              >
                                <TrashIcon aria-hidden="true" size="1em" />
                              </Button>
                            </div>
                            <ConceptMapView conceptMap={map} />
                          </Card>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </CollapsibleContent>
            </Collapsible>
          </section>
        </div>
      </ScrollArea>
    </div>
  );
};

export default StudioSidebar;
