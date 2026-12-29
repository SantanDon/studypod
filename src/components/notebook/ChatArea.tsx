import StudioAudioCommandCard from './StudioAudioCommandCard';
import { parseStudioAudioIntent, useStudioAudioCommands } from '@/lib/audio/studioAudioCommands';
import { lazy, Suspense, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Bot, List, Ellipsis, MessageSquare, Trash2, Search, Share2, UploadIcon } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useChatMessages, type ChatMessageRequest } from '@/hooks/useChatMessages';
import { useSources } from '@/hooks/useSources';
import { useGuest, useNotebookLimits } from '@/hooks/useGuest';
import MarkdownRenderer from '@/components/chat/MarkdownRenderer';
import ChatInput from '@/components/chat/ChatInput';
import SovereignChatIntro from '@/components/chat/SovereignChatIntro';
import PassageIntro from '@/components/chat/PassageIntro';
import { isOllamaEnabled } from '@/config/ollamaConfig';
import { isCompatibleLocalModelSelected } from '@/config/localModelConfig';
import { getPersonalProviderConnection } from '@/lib/ai/personalProviderContext';
import CaptureButtons from './CaptureButtons';
import ChatEvidenceScope, { ChatEvidenceScopeValue } from './ChatEvidenceScope';
import type { Citation, EnhancedChatMessage, GuestQuestionScope } from '@/types/message';
import { IMMERSIVE_PROMPTS, BOOKMARK_PROMPTS, CHAT_FOLLOW_UP_PROMPTS } from '@/config/prompts';
import { useToast } from '@/hooks/use-toast';
import { useStore } from 'zustand';
import { useAudiobookWorkspace } from '@/hooks/useAudiobookWorkspace';
import { resolveChatSourceIds, resolveUsableAudiobookReadingContext } from './chatSourceScope';
import { getReadingFollowUpPrompts, getVisibleChatQuestion, withAudiobookReadingContext } from '@/lib/audio/readingContext';
import {
  getSourceProcessingStatus,
  isSourceUsableForGroundedChat,
  parseSourceProcessingMetadata,
} from '@/lib/sources/sourceProcessing';
import {
  AUDIO_LISTENING_QUESTION_EVENT,
  buildAudioListeningQuestionMessage,
  clearQueuedAudioListeningQuestion,
  consumeQueuedAudioListeningQuestion,
  type QueuedListeningQuestion,
} from '@/lib/audio/listeningQuestion';
import { VideoChatRecovery } from './TranscriptRecoveryDialog';
import { formatDisplayTitle } from '@/lib/utils/displayTitle';
import { useOpenSourceImport } from './sourceImportContext';
import {
  SOURCE_LEARNING_QUESTION_EVENT,
  buildSourceLearningQuestionMessage,
  readLearningSelection,
  claimSourceLearningQuestion,
  consumeQueuedSourceLearningQuestion,
  restoreSourceLearningDraft,
  serializeSourceLearningDraft,
  type SourceLearningDraft,
  type SourceLearningQuestionRequest,
} from '@/lib/sources/sourceLearningQuestion';
const ResearchFurtherDialog = lazy(() => import('./ResearchFurtherDialog'));

const QuestionScope = ({ scope, titles }: {
  scope: GuestQuestionScope;
  titles: ReadonlyMap<string, string> | null;
}) => {
  // Never infer a historical selection from the current reader or citations.
  if (!Array.isArray(scope.sourceIds) || !scope.sourceIds.every(id => typeof id === 'string')) return null;
  let label: string;
  if (scope.kind === 'all') {
    label = `All ready sources · ${scope.sourceIds.length}`;
  } else if (scope.kind === 'selected' && scope.sourceIds.length) {
    label = titles
      ? `Selected · ${scope.sourceIds.map(id => titles.get(id) ?? 'Source unavailable').join(', ')}`
      : 'Selected sources';
  } else return null;
  return <p className="mb-1 line-clamp-2 break-words text-xs font-medium" title={label}>
    <span className="sr-only">Question scope: </span>{label}
  </p>;
};

const DialogLoading = () => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-sm">
    <div className="rounded-xl border border-border bg-background px-5 py-3 text-sm text-muted-foreground shadow-xl">
      Loading…
    </div>
  </div>
);


import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';

interface ChatAreaProps {
  hasSource: boolean;
  notebookId?: string;
  notebook?: {
    id: string;
    title: string;
    description?: string;
    generation_status?: string;
    icon?: string;
    example_questions?: string[];
    joinCode?: string;
    join_code?: string;
  } | null;
  activeSourceId?: string | null;
  onCitationClick?: (citation: Citation) => void;
}



const ChatArea = (props: ChatAreaProps) => {
  const workspace = useAudiobookWorkspace();
  return <ListenerChat key={JSON.stringify([workspace.listener, props.notebookId])} {...props} workspace={workspace} />;
};

const ListenerChat = ({
  workspace: { listener, store },
  hasSource,
  notebookId,
  notebook,
  activeSourceId,
  onCitationClick
}: ChatAreaProps & { workspace: ReturnType<typeof useAudiobookWorkspace> }) => {
  const [message, setMessage] = useState('');
  const [failedMessage, setFailedMessage] = useState<string | null>(null);
  const learningDraftRef = useRef<SourceLearningDraft | null>(null);
  const learningRequestInFlight = useRef(false);
  const [chatScope, setChatScope] = useState<ChatEvidenceScopeValue>('all');
  const [hasExplicitAllScope, setHasExplicitAllScope] = useState(false);
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const [pendingUserMessage, setPendingUserMessage] = useState<string | null>(null);
  const [showAiLoading, setShowAiLoading] = useState(false);
  const [clickedQuestions, setClickedQuestions] = useState<Set<string>>(new Set());
  const openSourceImport = useOpenSourceImport();
  const [showResearchDialog, setShowResearchDialog] = useState(false);
  const [chatMode, setChatMode] = useState<'study' | 'agent'>('study');
  const [responseStyle, setResponseStyle] = useState<'dense' | 'conversational'>('dense');
  const { toast } = useToast();
  const [isShareOpen, setIsShareOpen] = useState(false);
  const retryHandlerRef = useRef<((request: ChatMessageRequest) => void) | null>(null);
  const readingContext = useStore(store, (state) => notebookId
    ? state.readingContextByNotebook?.[notebookId]
    : undefined);
  
  const { isGuest, sendGuestMessage, showAuthPrompt } = useGuest();
  const { canSendMessage, messagesRemaining } = useNotebookLimits(notebookId);
  
  const isGenerating = notebook?.generation_status === 'generating' || notebook?.generation_status === 'processing';
  
  const {
    messages,
    sendMessageAsync,
    isSending,
    deleteChatHistory,
    isDeletingChatHistory
  } = useChatMessages(notebookId, (request) => retryHandlerRef.current?.(request));
  
  const {
    sources,
    isLoading: sourcesLoading,
    isFetching: sourcesFetching,
    error: sourcesError,
    retrySources
  } = useSources(notebookId);

  const sourcesSettled = !sourcesLoading && !sourcesFetching && !sourcesError && Array.isArray(sources);
  const scopeTitles = useMemo(() => isGuest && sourcesSettled
    ? new Map(sources.filter(isSourceUsableForGroundedChat)
      .map(source => [source.id, formatDisplayTitle(source.title, 'Untitled source')]))
    : null, [isGuest, sources, sourcesSettled]);
  const readingSourceUsable = Boolean(readingContext?.sourceId && sources?.some((source) =>
    source.id === readingContext.sourceId && isSourceUsableForGroundedChat(source)));
  const usableReadingContext = resolveUsableAudiobookReadingContext(readingContext, readingSourceUsable);
  
  const sourceCount = sources?.length || 0;
  const activeSource = sources?.find((source) => source.id === activeSourceId) || null;
  const activeSourceUsable = activeSource ? isSourceUsableForGroundedChat(activeSource) : false;
  const draftStorageKey = notebookId && listener
    ? 'studypod:chat-draft:' + JSON.stringify([listener, notebookId])
    : null;

  const hasReadySource = sources?.some(isSourceUsableForGroundedChat) || false;
  const missingVideos = (sources ?? []).flatMap(source => {
    if (source.type !== 'youtube' || (chatScope === 'active' && source.id !== activeSourceId)) return [];
    const { transcriptStatus, videoId } = parseSourceProcessingMetadata(source.metadata);
    if (transcriptStatus !== 'metadata_only') return [];
    const url = source.url || (typeof videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(videoId)
      ? 'https://www.youtube.com/watch?v=' + videoId : '');
    return url ? [{ id: source.id, title: formatDisplayTitle(source.title, 'YouTube video'), url }] : [];
  });
  const hasProcessingSource = sources?.some((source) => {
    const status = getSourceProcessingStatus(source);
    return status === 'pending' || status === 'uploading' || status === 'extracting' || status === 'processing' || status === 'indexing';
  }) || false;
  const hasFailedSource = sources?.some((source) => getSourceProcessingStatus(source) === 'failed') || false;
  const searchOnly = !isOllamaEnabled() && !isCompatibleLocalModelSelected() && !getPersonalProviderConnection();
  const visibleDraft = readLearningSelection(message);
  const description = notebook?.description?.trim();
  const showDescription = isGenerating || (description && description !== 'Add sources and start exploring'
    && !/^Study material imported from a .* source\.$/.test(description)
    && !sources?.some(source => source.content?.slice(0, 1024).replace(/\s+/g, ' ').trim().slice(0, 240) === description));
  const introSources = useMemo(() => (chatScope === 'active' ? (activeSource ? [activeSource] : []) : sources ?? [])
    .filter(isSourceUsableForGroundedChat), [activeSource, chatScope, sources]);
  const hasConversation = messages.length > 0 || !!pendingUserMessage || showAiLoading || !!failedMessage;

  const isChatDisabled = sourceCount === 0 || !hasReadySource || (chatScope === 'active' && !activeSourceUsable);

  const recovery = notebookId && missingVideos.length > 0 && (
    <VideoChatRecovery
      key={JSON.stringify([listener, notebookId])}
      notebookId={notebookId}
      videos={missingVideos}
      compact={!isChatDisabled}
    />
  );
  const needsTranscript = isChatDisabled && !!recovery;

  // Ref for auto-scrolling to the most recent message
  const latestMessageRef = useRef<HTMLDivElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (hydratedDraftKey === draftStorageKey) return;
    learningDraftRef.current = null;
    if (!draftStorageKey || !listener || !notebookId) {
      setMessage('');
      setHydratedDraftKey(null);
      return;
    }
    try {
      const restored = restoreSourceLearningDraft(localStorage.getItem(draftStorageKey) || '', notebookId, listener);
      if (restored.draft && !sourcesSettled) return;
      if (!restored.draft || sources.some(source => source.id === restored.draft?.sourceId)) {
        learningDraftRef.current = restored.draft;
        setMessage(restored.content);
      }
    } catch {
      setMessage('');
    }
    setFailedMessage(null);
    setHydratedDraftKey(draftStorageKey);
  }, [draftStorageKey, hydratedDraftKey, listener, notebookId, sources, sourcesSettled]);

  useEffect(() => {
    if (!draftStorageKey || hydratedDraftKey !== draftStorageKey) return;
    try {
      const draft = learningDraftRef.current;
      // A reload during a request should recover the scoped question too.
      const content = message || (draft?.notebookId === notebookId && draft.content === pendingUserMessage ? pendingUserMessage : '') || '';
      if (content.trim()) localStorage.setItem(draftStorageKey, serializeSourceLearningDraft(content, notebookId!, draft));
      else localStorage.removeItem(draftStorageKey);
    } catch {
      // Draft persistence is best-effort and must never block chat.
    }
  }, [draftStorageKey, hydratedDraftKey, message, notebookId, pendingUserMessage]);

  useEffect(() => {
    const draft = learningDraftRef.current;
    if (!draft || !sourcesSettled || sources.some(source => source.id === draft.sourceId)) return;
    // A removed source cannot be retried or silently turned into a general question.
    learningDraftRef.current = null;
    setMessage(current => current === draft.content ? '' : current);
    setFailedMessage(current => current === draft.content ? null : current);
    try { if (draftStorageKey) localStorage.removeItem(draftStorageKey); } catch { /* Storage is optional. */ }
  }, [draftStorageKey, sources, sourcesSettled]);

  const handleMessageChange = useCallback((content: string) => {
    // Editing creates an ordinary draft; never attach a previous passage's scope.
    learningDraftRef.current = null;
    setHydratedDraftKey(draftStorageKey);
    setMessage(content);
  }, [draftStorageKey]);

  useEffect(() => {
    if (chatScope === 'active' && !activeSourceUsable) {
      setChatScope('all');
      setHasExplicitAllScope(false);
    }
  }, [activeSourceUsable, chatScope]);
  // Auto-scroll when pending message is set, when messages update, or when AI loading appears
  useEffect(() => {
    if (latestMessageRef.current && scrollAreaRef.current) {
      // Find the viewport within the ScrollArea
      const viewport = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]');
      if (viewport) {
        // Use a small delay to ensure the DOM has updated
        setTimeout(() => {
          const anchor = latestMessageRef.current;
          const panel = anchor?.closest('.notebook-chat');
          // When the composer scrolls with the conversation, keep the answer in view.
          const target = panel && getComputedStyle(panel).overflowY === 'auto' && !showAiLoading
            ? anchor?.previousElementSibling ?? anchor : anchor;
          target?.scrollIntoView({
            behavior: 'smooth',
            block: 'start'
          });
        }, 50);
      }
    }
  }, [pendingUserMessage, messages.length, showAiLoading]);
  const handleSendMessage = useCallback(async (messageText?: string, sourceIdsOverride?: string[], isToastRetry = false) => {
    const textToSend = messageText || message.trim();
    if (textToSend && notebookId) {
      const learningDraft = learningDraftRef.current;
      const isLearningDraft = learningDraft?.notebookId === notebookId && learningDraft.content === textToSend;
      const scopedSourceIds = sourceIdsOverride ?? (isLearningDraft ? [learningDraft.sourceId] : undefined);
      if (scopedSourceIds?.some(id => !sources?.some(source => source.id === id))) return;
      if (isLearningDraft) {
        if (!sourcesSettled) return;
        const source = sources?.find((item) => item.id === learningDraft.sourceId);
        if (!source || !isSourceUsableForGroundedChat(source) || isSending || showAiLoading) {
          setMessage(textToSend);
          toast({ title: 'Passage question saved as a draft', description: 'Wait for the source and current response to be ready, then send your question.' });
          return;
        }
      }
      const passageSearch = isGuest && /^find (?:a )?passage:/i.test(textToSend);
      const audioIntent = !passageSearch && !scopedSourceIds ? parseStudioAudioIntent(textToSend) : null;
      if (audioIntent) {
        const accepted = useStudioAudioCommands.getState().draft(notebookId, audioIntent, activeSourceId);
        if (accepted) { setMessage(''); setFailedMessage(null); }
        else toast({ title: 'An audio command is already waiting', description: 'Finish or dismiss that command before sending another.' });
        return;
      }
      // Check guest message limit
      if (isGuest && !canSendMessage) {
        showAuthPrompt('send more messages');
        return;
      }


      try {
        if (!isToastRetry || failedMessage === textToSend) setFailedMessage(null);
        // Store the pending message to display immediately
        setPendingUserMessage(textToSend);
        const preserveDraft = isToastRetry && message.trim() !== textToSend;
        if (!preserveDraft) setMessage('');

        // Show AI loading immediately
        setShowAiLoading(true);

        // Use sendMessageAsync to properly await the response
        const send = () => sendMessageAsync({
          notebookId: notebookId,
          role: 'user',
          ...(passageSearch ? { localPassageOnly: true } : {}),
          content: passageSearch || isLearningDraft ? textToSend : withAudiobookReadingContext(textToSend, usableReadingContext),
          responseStyle,
          sourceIds: resolveChatSourceIds({
            explicitSourceIds: scopedSourceIds,
            chatScope,
            activeSourceId,
            hasExplicitAllScope,
            readingSourceId: readingContext?.sourceId,
            readingSourceUsable,
          }),
        });

        if (isGuest) await sendGuestMessage(notebookId, send);
        else await send();

        // Clear pending message, draft, and loading state after response
        setPendingUserMessage(null);
        if (!isToastRetry || failedMessage === textToSend) setFailedMessage(null);
        setShowAiLoading(false);
        if (learningDraftRef.current === learningDraft) learningDraftRef.current = null;
      } catch (error) {
        console.error('❌ Failed to send message:', error);
        // A newer passage or notebook draft takes precedence over this failed request.
        if (learningDraftRef.current === learningDraft && (!isToastRetry || message.trim() === textToSend)) {
          // Keep app-generated listening/reader context in the request for retry,
          // but show only the learner's question in the composer.
          setMessage(getVisibleChatQuestion(textToSend));
          setFailedMessage(textToSend);
        }
        setPendingUserMessage(null);
        setShowAiLoading(false);
      }
    }
  }, [
    activeSourceId,
    canSendMessage,
    chatScope,
    hasExplicitAllScope,
    failedMessage,
    sendGuestMessage,
    isGuest,
    isSending,
    message,
    notebookId,
    responseStyle,
    readingContext,
    readingSourceUsable,
    usableReadingContext,
    sendMessageAsync,
    showAuthPrompt,
    showAiLoading,
    sources,
    sourcesSettled,
    toast,
  ]);

  useEffect(() => {
    retryHandlerRef.current = (request) => {
      if (request.notebookId !== notebookId || request.role !== 'user' || !failedMessage) return;
      if (withAudiobookReadingContext(failedMessage, usableReadingContext) !== request.content) return;
      void handleSendMessage(failedMessage, request.sourceIds, true);
    };
    return () => { retryHandlerRef.current = null; };
  }, [failedMessage, handleSendMessage, notebookId, usableReadingContext]);

  const handleAudioListeningQuestion = useCallback((request: QueuedListeningQuestion) => {
    if (!listener || request.listener !== listener || !notebookId || request.notebookId !== notebookId) return;
    const requestedSource = sources?.find((source) => source.id === request.sourceId);
    const questionMessage = buildAudioListeningQuestionMessage(request);
    clearQueuedAudioListeningQuestion(notebookId, listener);
    setChatMode('study');
    setChatScope('all');
    setHasExplicitAllScope(false);

    if (!requestedSource || !isSourceUsableForGroundedChat(requestedSource)) {
      setMessage(questionMessage);
      toast({
        title: 'Audio question is ready',
        description: 'The source is still processing, so StudyPod kept your question as a draft instead of sending it ungrounded.',
      });
      return;
    }

    void handleSendMessage(questionMessage, [request.sourceId]);
  }, [listener, handleSendMessage, notebookId, sources, toast]);

  useEffect(() => {
    if (!notebookId) return;

    const queued = consumeQueuedAudioListeningQuestion(notebookId, listener);
    if (queued) handleAudioListeningQuestion(queued);

    const onAudioQuestion = (event: Event) => {
      const request = (event as CustomEvent<QueuedListeningQuestion>).detail;
      if (!request || request.notebookId !== notebookId) return;
      handleAudioListeningQuestion(request);
    };

    window.addEventListener(AUDIO_LISTENING_QUESTION_EVENT, onAudioQuestion);
    return () => window.removeEventListener(AUDIO_LISTENING_QUESTION_EVENT, onAudioQuestion);
  }, [listener, handleAudioListeningQuestion, notebookId]);

  const handleSourceLearningQuestion = useCallback((request: SourceLearningQuestionRequest) => {
    if (!listener || !notebookId || !sourcesSettled) return;
    const source = sources.find(item => item.id === request.sourceId);
    if (!source || !claimSourceLearningQuestion(request, notebookId, listener)) return;
    const question = buildSourceLearningQuestionMessage(request, searchOnly && request.action === 'explain');
    learningDraftRef.current = { listener, notebookId, content: question, sourceId: request.sourceId };
    setChatMode('study');
    setChatScope('all');
    setHasExplicitAllScope(false);
    if (!isSourceUsableForGroundedChat(source) || isSending || showAiLoading || learningRequestInFlight.current || (isGuest && !canSendMessage)) {
      setMessage(question);
      toast({ title: 'Passage question saved as a draft', description: 'Your selected passage is kept here. Send it when the source and chat are ready.' });
      return;
    }
    learningRequestInFlight.current = true;
    void handleSendMessage(question, [request.sourceId]).finally(() => { learningRequestInFlight.current = false; });
  }, [canSendMessage, handleSendMessage, isGuest, isSending, listener, notebookId, searchOnly, showAiLoading, sources, sourcesSettled, toast]);

  useEffect(() => {
    if (!notebookId || !listener || !sourcesSettled) return;
    // Treat events only as wake-ups. Read the current listener's own queue once,
    // after the source list resolves, even when the mobile chat mounted late.
    const deliver = () => {
      const queued = consumeQueuedSourceLearningQuestion(notebookId, listener);
      if (queued) handleSourceLearningQuestion(queued);
    };
    const onLearningQuestion = (event: Event) => {
      const request = (event as CustomEvent<SourceLearningQuestionRequest>).detail;
      if (request?.listener === listener && request.notebookId === notebookId) deliver();
    };
    window.addEventListener(SOURCE_LEARNING_QUESTION_EVENT, onLearningQuestion);
    deliver();
    return () => window.removeEventListener(SOURCE_LEARNING_QUESTION_EVENT, onLearningQuestion);
  }, [handleSourceLearningQuestion, listener, notebookId, sourcesSettled]);

  const handleRefreshChat = () => {
    if (notebookId) {
      deleteChatHistory(notebookId);
      // Reset clicked questions when chat is refreshed
      setClickedQuestions(new Set());
    }
  };

  const handleShareNotebook = () => {
    if (notebook?.joinCode || notebook?.join_code) {
      const code = notebook.joinCode || notebook.join_code;
      navigator.clipboard.writeText(code);
      toast({
        title: "Join code copied!",
        description: `Code ${code} copied to clipboard. Share it with your teammate!`,
      });
      setIsShareOpen(true);
    }
  };
  const handleExampleQuestionClick = (question: string) => {
    // Add question to clicked set to remove it from display
    setClickedQuestions(prev => new Set(prev).add(question));
    setMessage(question);
    handleSendMessage(question);
  };

  // Helper function to determine if message is from user
  const isUserMessage = (msg: EnhancedChatMessage) => {
    const messageType = msg.message?.type;
    return messageType === 'human';
  };

  // Helper function to determine if message is from AI
  const isAiMessage = (msg: EnhancedChatMessage) => {
    const messageType = msg.message?.type;
    return messageType === 'ai';
  };

  // Get the index of the last message for auto-scrolling
  const shouldShowScrollTarget = () => {
    return messages.length > 0 || pendingUserMessage || showAiLoading || failedMessage;
  };

  // Show refresh button if there are any messages (including system messages)
  const shouldShowRefreshButton = messages.length > 0;

  // Agent-specific collaboration prompts from the Sovereign Immersion library
  const getAgentPrompts = () => {
    return IMMERSIVE_PROMPTS.flatMap(category => 
      category.prompts.map(prompt => ({
        text: prompt,
        category: category.label
      }))
    );
  };

  const agentPrompts = getAgentPrompts();

  const hasOnlyTweets = sources && sources.length > 0 && sources.every(s => s.type === 'tweet');

  // Get example questions from the notebook, filtering out clicked ones
  const exampleQuestions = chatMode === 'agent' 
    ? agentPrompts
        .filter(p => !clickedQuestions.has(p.text))
        .map(p => p.text)
    : (hasOnlyTweets
        ? BOOKMARK_PROMPTS.filter(q => !clickedQuestions.has(q))
        : (notebook?.example_questions?.filter(q => !clickedQuestions.has(q)) || [])
      );

  // Keep useful next-step prompts available after the first exchange, when
  // notebook starter questions have already been used or dismissed.
  const contextualFollowUps = usableReadingContext
    ? getReadingFollowUpPrompts(usableReadingContext)
    : CHAT_FOLLOW_UP_PROMPTS;
  const followUpQuestions = contextualFollowUps.filter((question) => !clickedQuestions.has(question));

  // Update placeholder text based on processing status
  const getPlaceholderText = () => {
    if (isChatDisabled) {
      if (sourceCount === 0) {
        return "Add a source to get started...";
      } else if (hasProcessingSource) {
        return "Sources are still processing...";
      } else if (hasFailedSource) {
        return "Source extraction failed. Add or retry a source to chat.";
      } else if (missingVideos.length) {
        return "Add a transcript to start chatting.";
      } else {
        return "Add a ready source to chat...";
      }
    }
    if (isGuest) return chatMode === 'agent' ? 'Explore your sources' : 'Ask your sources';
    if (chatScope === 'active' && activeSource) {
      return `Ask only ${activeSource.title}...`;
    }
    return chatMode === 'agent' ? "Ask for a summary or comparison…" : "Ask about your sources…";
  };
  return <div className="notebook-chat flex-1 flex flex-col h-full overflow-hidden">
      {!hasSource && sourceCount === 0 && sourcesLoading ? (
        <div role="status" className="flex-1 flex items-center justify-center p-8 text-sm text-muted-foreground">Loading sources...</div>
      ) : !hasSource && sourceCount === 0 && sourcesError ? (
        <div role="alert" className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center">
          <h2 className="text-lg font-semibold text-foreground">Could not load sources</h2>
          <p className="max-w-sm text-sm text-muted-foreground">Reload your sources to keep asking questions.</p>
          <Button type="button" disabled={sourcesFetching} onClick={() => void retrySources()}>
            {sourcesFetching ? 'Retrying…' : 'Retry loading sources'}
          </Button>
        </div>
      ) : hasSource || message.length > 0 ? <div className="notebook-conversation flex-1 flex flex-col h-full overflow-hidden">
        {/* Chat Header */}
          <div className="px-3 py-2 sm:px-5 sm:py-3 border-b border-border shrink-0 bg-background">
        <div className="max-w-4xl mx-auto">
          <div className="studypod-chat-toolbar flex items-center justify-between gap-1 sm:flex-wrap sm:gap-2">
              <div className="contents sm:flex sm:items-center sm:gap-4">
                <h2 className="sr-only">
                  {chatMode === 'agent' ? 'Explore your sources' : 'Study Chat'}
                </h2>
                {searchOnly ? <span className="text-base font-semibold tracking-tight">Chat</span> : <div className="flex shrink-0 bg-muted p-0.5 rounded-lg">
                  <button 
                    onClick={() => setChatMode('study')}
                    aria-pressed={chatMode === 'study'}
                    className={`min-h-11 min-w-11 px-1.5 py-1 min-[360px]:px-2.5 sm:min-h-10 sm:px-3 text-sm rounded-md transition-colors ${chatMode === 'study' ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    Study
                  </button>
                  <button 
                    title="Explore ideas, compare sources or try a writing prompt"
                    onClick={() => setChatMode('agent')}
                    aria-pressed={chatMode === 'agent'}
                    className={`min-h-11 min-w-11 px-1.5 py-1 min-[360px]:px-2.5 sm:min-h-10 sm:px-3 text-sm rounded-md transition-colors flex items-center gap-1 ${chatMode === 'agent' ? 'bg-primary/10 text-primary shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    <Bot className="hidden h-3.5 w-3.5 min-[360px]:block" aria-hidden="true" />
                    <span>Explore<span className="sr-only sm:not-sr-only"> ideas</span></span>
                  </button>
                </div>}
              </div>
              
            <div className="studypod-chat-scope min-w-0 max-sm:!order-none">
              <ChatEvidenceScope
                value={chatScope}
                onChange={(scope) => { setChatScope(scope); setHasExplicitAllScope(scope === 'all'); }}
                activeSourceTitle={activeSource?.title}
                activeSourceUsable={activeSourceUsable}
              />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="More chat actions" title="Response style and chat actions" className="h-11 w-11 shrink-0 rounded-xl">
                  <Ellipsis className="h-5 w-5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>Response style</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={responseStyle} onValueChange={(style) => setResponseStyle(style === 'dense' ? 'dense' : 'conversational')}>
                  <DropdownMenuRadioItem className="min-h-11 gap-2" value="dense">
                    <List className="h-4 w-4" aria-hidden="true" /> Detailed
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem className="min-h-11 gap-2" value="conversational">
                    <MessageSquare className="h-4 w-4" aria-hidden="true" /> Conversational
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => setShowResearchDialog(true)}>
                  <Search className="h-4 w-4" aria-hidden="true" /> Research further
                </DropdownMenuItem>
                {(notebook?.joinCode || notebook?.join_code) && (
                  <DropdownMenuItem className="min-h-11 gap-2" onSelect={handleShareNotebook}>
                    <Share2 className="h-4 w-4" aria-hidden="true" /> Share notebook
                  </DropdownMenuItem>
                )}
                {shouldShowRefreshButton && (
                  <DropdownMenuItem className="min-h-11 gap-2 text-destructive" onSelect={handleRefreshChat} disabled={isDeletingChatHistory || isChatDisabled}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> Clear chat
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
            </div>
          </div>

          {sourcesError && sourceCount > 0 && (
            <div role="alert" className="flex items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100">
              <span>Could not refresh sources. Showing the last loaded list.</span>
              <Button type="button" variant="outline" size="sm" disabled={sourcesFetching} onClick={() => void retrySources()}>
                {sourcesFetching ? 'Retrying…' : 'Retry loading sources'}
              </Button>
            </div>
          )}
          <ScrollArea className="notebook-chat-history flex-1 h-full bg-background dark:bg-background" ref={scrollAreaRef}>
             {!hasConversation && recovery}
             {!needsTranscript && !hasConversation && showDescription && (
               <div className="mx-auto max-w-3xl px-5 pt-4 sm:px-8">
                 <div className="rounded-xl border border-primary/15 bg-primary/5 px-4 py-3 text-sm leading-6 text-foreground">
                   {isGenerating ? (
                     <p>StudyPod is reading your source and preparing an overview.</p>
                   ) : (
                     <MarkdownRenderer
                       content={description || ''}
                       className="prose prose-sm max-w-none dark:prose-invert"
                     />
                   )}
                 </div>
               </div>
             )}
             {!isChatDisabled && !hasConversation && (
               searchOnly ? <PassageIntro sources={introSources} onOpen={onCitationClick} />
                 : <SovereignChatIntro onPromptClick={handleExampleQuestionClick} />
             )}

             <div className="mx-auto max-w-4xl px-5 py-6 sm:px-8">
               {/* Chat Messages */}
                {(messages.length > 0 || pendingUserMessage || showAiLoading || failedMessage) && <div className="mb-6 space-y-4">
                    {messages.map((msg, index) => <div key={msg.id} className={`group flex ${isUserMessage(msg) ? 'justify-end' : 'justify-start'}`}>
                        <div className={`${isUserMessage(msg) ? 'min-w-0 max-w-xs lg:max-w-md px-4 py-2 bg-blue-600 text-white rounded-lg' : 'w-full'}`}>
                          {isGuest && isUserMessage(msg) && msg.questionScope &&
                            <QuestionScope scope={msg.questionScope} titles={scopeTitles} />}
                          <div className={isUserMessage(msg) ? '' : 'prose prose-gray dark:prose-invert max-w-none text-gray-800 dark:text-gray-200'}>
                            <MarkdownRenderer
                              question={index > 0 && isUserMessage(messages[index - 1])
                                ? getVisibleChatQuestion(String(messages[index - 1].message.content)) : undefined}
                              content={isUserMessage(msg) && typeof msg.message.content === 'string'
                                ? getVisibleChatQuestion(msg.message.content) : msg.message.content}
                              onCitationClick={onCitationClick}
                              isUserMessage={isUserMessage(msg)}
                            />
                          </div>
                          {isAiMessage(msg) && <div className="mt-2 flex justify-start">
                              <CaptureButtons content={msg.message.content} notebookId={notebookId} />
                            </div>}
                        </div>
                      </div>)}
                    
                    {/* Pending user message */}
                    {pendingUserMessage && <div className="flex justify-end">
                        <div className="max-w-xs lg:max-w-md px-4 py-2 bg-blue-600 text-white rounded-lg">
                          <MarkdownRenderer content={getVisibleChatQuestion(pendingUserMessage)} className="" isUserMessage={true} />
                        </div>
                      </div>}
                    
                    {/* AI Loading Indicator */}
                    {showAiLoading && <div className="flex justify-start" ref={latestMessageRef}>
                        <div className="flex items-center space-x-2 px-4 py-3 bg-muted rounded-lg">
                          <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce"></div>
                          <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce" style={{
                    animationDelay: '0.1s'
                  }}></div>
                          <div className="w-2 h-2 bg-muted-foreground rounded-full animate-bounce" style={{
                    animationDelay: '0.2s'
                  }}></div>
                        </div>
                      </div>}
                    
                    {failedMessage && !pendingUserMessage && !showAiLoading && (
                      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-medium">Message not sent</p>
                            <p className="mt-1 text-xs opacity-80">Your draft was restored. Retry without retyping it.</p>
                          </div>
                          <div className="flex gap-2">
                            <Button size="sm" variant="outline" onClick={() => setFailedMessage(null)}>
                              Dismiss
                            </Button>
                            <Button size="sm" onClick={() => handleSendMessage(failedMessage)} disabled={isSending}>
                              Retry
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Scroll target for when no AI loading is shown */}
                    {!showAiLoading && shouldShowScrollTarget() && <div ref={latestMessageRef} />}
                  </div>}
             </div>
             {hasConversation && recovery}
          </ScrollArea>

          {notebookId && <StudioAudioCommandCard notebookId={notebookId} sources={sources || []} />}
          {/* Chat Input - Fixed at bottom */}
          {!needsTranscript && <ChatInput
            message={visibleDraft ? visibleDraft.label + '\n' + visibleDraft.passage : message}
            onMessageChange={handleMessageChange}
            onSend={() => handleSendMessage()}
            onFindPassage={isGuest ? () => {
              const draft = learningDraftRef.current;
              const scope = draft?.notebookId === notebookId && draft?.content === message.trim() ? [draft.sourceId] : undefined;
              void handleSendMessage('Find passage: ' + getVisibleChatQuestion(message.trim()).replace(/^find (?:a )?passage:\s*/i, ''), scope);
            } : undefined}
            disabled={isChatDisabled}
            isLoading={isSending || !!pendingUserMessage}
            sourceCount={sourceCount}
            exampleQuestions={searchOnly ? [] : hasConversation ? followUpQuestions : exampleQuestions.slice(0, 2)}
            onExampleQuestionClick={handleExampleQuestionClick}
            placeholder={getPlaceholderText()}
            remainingMessages={isGuest ? messagesRemaining : undefined}
          />}
        </div> :
    // Empty State
    <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-8 overflow-hidden bg-background dark:bg-background">
          <div className="text-center mb-8">
            <div className="w-16 h-16 rounded-full mx-auto mb-4 flex items-center justify-center bg-gray-100 dark:bg-muted">
              <UploadIcon aria-hidden="true" className="h-8 w-8 text-slate-600 dark:text-slate-400" />
            </div>
            <h2 className="text-xl font-medium text-gray-900 dark:text-foreground mb-2">Add a source to get started</h2>
            <p className="mb-4 text-sm text-muted-foreground">Add a file, paste text, or share a link, then ask questions about it.</p>
            <Button onClick={openSourceImport}>
              <UploadIcon aria-hidden="true" className="h-4 w-4 mr-2" />
              Add a source
            </Button>
          </div>

        </div>}
      
      {/* Footer */}
      <div className="notebook-chat-hint p-4 border-t border-border flex-shrink-0 bg-background dark:bg-background">
        <p className="pr-16 text-center text-xs text-muted-foreground sm:pr-0">Check the cited passage to verify an answer.</p>
      </div>
      
      
      {/* Research Further Dialog */}
      {showResearchDialog && (
        <Suspense fallback={<DialogLoading />}>
          <ResearchFurtherDialog open={showResearchDialog} onOpenChange={setShowResearchDialog} notebookId={notebookId} />
        </Suspense>
      )}

      {/* Share Dialog */}
      <Dialog open={isShareOpen} onOpenChange={setIsShareOpen}>
        <DialogContent className="sm:max-w-md bg-white dark:bg-card border border-border rounded-2xl shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-medium text-foreground">Share Research Package</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Invite your teammates to collaborate. Share this notebook and let them ask their own questions.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="flex flex-col items-center justify-center bg-gray-50 dark:bg-muted/50 p-6 rounded-2xl border border-gray-100 dark:border-border">
              <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Join Code</span>
              <span className="text-3xl font-mono font-bold tracking-widest text-primary uppercase select-all">
                {notebook?.joinCode || notebook?.join_code}
              </span>
            </div>
            <div className="text-xs text-muted-foreground text-center bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100/50 dark:border-blue-900/30 p-3 rounded-xl">
              💡 Your teammates can enter this code in the <strong>"Join notebook"</strong> button on their dashboard to instantly clone/access this package of sources and notes.
            </div>
            <div className="flex justify-end">
              <Button onClick={() => setIsShareOpen(false)} className="bg-black hover:bg-gray-800 text-white rounded-xl px-6">
                Close
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>;
};

export default ChatArea;
