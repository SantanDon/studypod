import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SourceContentViewer from '@/components/chat/SourceContentViewer';
import ChatArea from '@/components/notebook/ChatArea';
import type { EnhancedChatMessage } from '@/types/message';
import { createSourceLearningQuestion, queueSourceLearningQuestion, SOURCE_LEARNING_QUESTION_EVENT } from '@/lib/sources/sourceLearningQuestion';
import { AUDIO_LISTENING_QUESTION_EVENT, queueAudioListeningQuestion } from '@/lib/audio/listeningQuestion';
import { audiobookWorkspace } from '@/stores/audiobookStore';

const listener = JSON.stringify(['account', 'reader']);
const draftKey = (book: string) => 'studypod:chat-draft:' + JSON.stringify([listener, book]);
const readerWorkspace = audiobookWorkspace(listener);

type TestSource = { metadata?: object; url?: string; id: string; title: string; type: string; content: string; processing_status: string };
type TestInputProps = { message: string; onMessageChange: (message: string) => void; onSend: () => void };
const state = vi.hoisted(() => ({ reader: 'reader', send: vi.fn(), toast: vi.fn(), retry: null as null | ((request: unknown) => void), sources: [] as TestSource[], busy: false, loading: false, guest: false, messages: [] as EnhancedChatMessage[] }));
vi.mock('@/hooks/useChatMessages', () => ({ useChatMessages: (_notebookId: string, onRetry?: (request: unknown) => void) => { state.retry = onRetry ?? null; return { messages: state.messages, sendMessageAsync: state.send, isSending: state.busy, deleteChatHistory: vi.fn(), isDeletingChatHistory: false }; } }));
vi.mock('@/hooks/useSources', () => ({ useSources: () => ({ sources: state.sources, isLoading: state.loading, isFetching: state.loading, error: null, retrySources: vi.fn() }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: state.reader } }) }));
vi.mock('@/hooks/useGuest', () => ({ useGuest: () => ({ isGuest: state.guest, incrementUsage: vi.fn(), showAuthPrompt: vi.fn() }), useNotebookLimits: () => ({ canSendMessage: true, messagesRemaining: 10 }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock('@/components/chat/ChatInput', () => ({ default: ({ message, onMessageChange, onSend }: TestInputProps) => <><textarea aria-label="Learning draft" value={message} onChange={e => onMessageChange(e.target.value)} /><button onClick={onSend}>Send draft</button></> }));
vi.mock('@/components/chat/SovereignChatIntro', () => ({ default: () => null }));
vi.mock('@/components/chat/MarkdownRenderer', () => ({ default: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock('@/components/notebook/StudioAudioCommandCard', () => ({ default: () => null }));
vi.mock('@/components/notebook/CaptureButtons', () => ({ default: () => null }));
vi.mock('@/components/notebook/ChatEvidenceScope', () => ({ default: () => null }));
vi.mock('@/components/notebook/AddSourcesDialog', () => ({ default: () => null }));
vi.mock('@/lib/audio/studioAudioCommands', () => ({ parseStudioAudioIntent: () => null, useStudioAudioCommands: { getState: () => ({ draft: vi.fn() }) } }));

vi.mock('@/hooks/useYoutubeProcessing', () => ({ useYoutubeProcessing: () => ({ recoverYoutubeTranscript: vi.fn() }) }));
vi.mock('@/components/notebook/YouTubeUrlInput', () => ({ default: ({ savedVideo }: { savedVideo: { id: string } }) => <textarea aria-label={'Transcript for ' + savedVideo.id} defaultValue="" /> }));

const readySource = { id: 'source-a', title: 'Cells', type: 'text', content: 'Cells use energy.', processing_status: 'completed' };
const makeRequest = (book: string) => createSourceLearningQuestion(book, { citation_id: 1, source_id: 'source-a', source_title: 'Cells', source_type: 'text', chunk_lines_from: 1, chunk_lines_to: 1 }, readySource.content, 'practice', listener)!;
const view = (book: string, hasSource = true) => <ChatArea notebookId={book} hasSource={hasSource} notebook={{ id: book, title: 'Learning test' }} />;

beforeEach(() => {
  state.guest = false; state.messages = [];
  state.reader = 'reader'; state.loading = false;
  state.send.mockReset().mockResolvedValue({}); state.toast.mockReset(); state.retry = null; state.busy = false; state.sources = [readySource];
  readerWorkspace.setState({ readingContextByNotebook: {} });
  localStorage.clear(); sessionStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('source learning chat delivery', () => {
  it('distinguishes repeated guest questions and hides titles of disabled or removed sources', () => {
    state.guest = true;
    const message = { type: 'human', content: 'Same question' } as const;
    state.messages = [
      { id: 'legacy', message },
      { id: 'every', message, questionScope: { kind: 'all', sourceIds: [readySource.id] } },
      { id: 'single', message, questionScope: { kind: 'selected', sourceIds: [readySource.id] } },
    ];
    const { rerender } = render(view('one'));
    expect(screen.getByTitle('All ready sources · 1')).toBeVisible();
    expect(screen.getByTitle('Selected · Cells')).toBeVisible();
    expect(screen.getAllByText('Question scope:')).toHaveLength(2);
    const another = { ...readySource, id: 'new', title: 'New source' };
    state.sources = [{ ...readySource, processing_status: 'failed', title: 'Private' }, another];
    rerender(view('one'));
    expect(screen.getByTitle('Selected · Source unavailable')).toBeVisible();
    expect(screen.queryByTitle(/Selected · (Cells|Private)/)).toBeNull();
    state.sources = [another, { ...another, id: 'more' }];
    rerender(view('one'));
    expect(screen.getByTitle('Selected · Source unavailable')).toBeVisible();
    expect(screen.getByTitle('All ready sources · 1')).toBeVisible();
  });
  it('offers repair for a link alone, keeping chat available if another source is ready', () => {
    const video = { ...readySource, id: 'video', type: 'youtube', title: 'Field recording', content: 'Link only',
      processing_status: 'degraded', metadata: { transcriptStatus: 'metadata_only', videoId: 'OQ0OOzOwsJY' } };
    state.sources = [video];
    const { rerender } = render(view('one'));
    expect(screen.getByRole('button', { name: 'Add transcript to chat' })).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByText(/Only the video link/)).toBeVisible();
    state.sources = [video, readySource];
    rerender(view('one'));
    expect(screen.queryByText(/Only the video link/)).toBeNull();
    expect(screen.getByText("1 video needs a transcript")).toBeVisible();
    state.sources = [video, { ...video, id: "video-2", title: "Second recording", metadata: {
      transcriptStatus: "metadata_only", videoId: "I8t4ZL7ZL64",
    } }, readySource];
    rerender(view('one'));
    fireEvent.click(screen.getByText("2 videos need a transcript"));
    const chooser = screen.getByRole("combobox", { name: /Choose a video/ });
    fireEvent.change(chooser, { target: { value: "video-2" } });
    expect(chooser).toHaveValue("video-2");
    expect(screen.getByText(/Chat uses the ready sources/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Add transcript to chat" })).toBeVisible();
    expect(state.send).not.toHaveBeenCalled();
  });
  it('preserves transcript drafts through unrelated list edits and resets on selected deletion, notebook and identity changes', () => {
    const video = { id: 'video-1', title: 'Recording', type: 'youtube', content: '', processing_status: 'completed', url: 'https://youtube.com/watch?v=OQ0OOzOwsJY', metadata: { transcriptStatus: 'metadata_only' } };
    const other = { ...video, id: 'video-2', title: 'Other recording' };
    state.sources = [video, other];
    const { rerender } = render(view('one'));
    fireEvent.click(screen.getByRole('button', { name: 'Add transcript to chat' }));
    fireEvent.change(screen.getByLabelText('Transcript for video-1'), { target: { value: 'My unfinished transcript' } });
    for (const sources of [[other, video], [other, video, { ...video, id: 'video-3' }], [video]]) {
      state.sources = sources;
      rerender(view('one'));
      expect(screen.getByLabelText('Transcript for video-1')).toHaveValue('My unfinished transcript');
    }
    state.sources = [other]; rerender(view('one'));
    expect(screen.queryByLabelText('Transcript for video-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add transcript to chat' }));
    expect(screen.getByLabelText('Transcript for video-2')).toHaveValue('');
    rerender(view('two'));
    expect(screen.queryByLabelText('Transcript for video-2')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add transcript to chat' }));
    state.reader = 'other-reader'; rerender(view('two'));
    expect(screen.queryByLabelText('Transcript for video-2')).toBeNull();
  });

  it('keeps a queued audio question, its draft and its event bound to the intended listener', async () => {
    const book = 'book-shared';
    const legacyKey = 'studypod:chat-draft:' + book;
    localStorage.setItem(legacyKey, 'Owner unknown');
    localStorage.setItem(draftKey(book), 'Private draft');
    state.reader = 'other';
    const { rerender } = render(view(book));
    act(() => queueAudioListeningQuestion({
      listener, notebookId: book, sourceId: 'source-a', sourceTitle: 'Private book',
      chapterId: 'one', chapterIndex: 0, chapterTitle: 'Private chapter', timeSeconds: 30, question: 'Why?',
    }));
    expect(state.send).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    expect(localStorage.getItem(draftKey(book))).toBe('Private draft');
    state.reader = 'reader';
    rerender(view(book));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].content).toContain('Private chapter');
    expect(localStorage.getItem(legacyKey)).toBe('Owner unknown');
  });

  it('hides the starter prompt after import and keeps a custom description', () => {
    const notebook = { id: 'book-ready', title: 'Reading' };
    const chat = (description: string) => <ChatArea notebookId={notebook.id} hasSource notebook={{ ...notebook, description }} />;
    const starter = 'Add sources and start exploring';
    const { rerender } = render(chat(starter));
    expect(screen.queryByText(starter)).toBeNull();
    rerender(chat('Read Part I'));
    expect(screen.getByText('Read Part I')).toBeTruthy();
  });

  it('passes a selected citation from the viewer to a single scoped chat send', async () => {
    const book = 'viewer-send';
    render(<>{view(book)}<SourceContentViewer notebookId={book} citation={{ citation_id: 1, source_id: readySource.id, source_title: readySource.title, source_type: 'text', chunk_lines_from: 1, chunk_lines_to: 1 }} sourceContent={readySource.content} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this passage' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0]).toMatchObject({ notebookId: book, sourceIds: [readySource.id], content: expect.stringContaining(readySource.content) });
  });
  it('keeps queued passages separate for two listeners with identical book, source and request IDs', async () => {
    const book = 'shared-ids';
    const request = makeRequest(book);
    state.reader = 'other';
    const { rerender } = render(view(book));
    act(() => queueSourceLearningQuestion(request));
    expect(state.send).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    act(() => queueSourceLearningQuestion({ ...request, listener: JSON.stringify(['account', 'other']), passage: 'My other question' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].content).toContain('My other question');
    state.reader = 'reader';
    rerender(view(book));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].content).toContain(readySource.content);
  });
  it('waits for the source list before consuming a queued passage', async () => {
    state.loading = true;
    state.sources = [];
    const book = 'loading-sources';
    const { rerender } = render(view(book));
    act(() => queueSourceLearningQuestion(makeRequest(book)));
    expect(state.send).not.toHaveBeenCalled();
    expect(localStorage.getItem(draftKey(book))).toBeNull();
    state.loading = false;
    state.sources = [readySource];
    rerender(view(book));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
  });
  it('discards a queued draft when its source is removed during chat', () => {
    state.busy = true;
    const book = 'deleted-draft';
    const { rerender } = render(view(book));
    act(() => queueSourceLearningQuestion(makeRequest(book)));
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain(readySource.content);
    state.busy = false;
    state.sources = [{ ...readySource, id: 'new' }];
    rerender(view(book));
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    expect(localStorage.getItem(draftKey(book))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    expect(state.send).not.toHaveBeenCalled();
  });
  it.each([
    { version: 1 },
    { version: 2, listener: JSON.stringify(['account', 'elsewhere']) },
  ])('rejects a stale or displaced passage draft %o', envelope => {
    const book = 'stale-envelope';
    localStorage.setItem(draftKey(book), JSON.stringify({
      kind: 'source-learning-draft', notebookId: book, sourceId: readySource.id, content: readySource.content, ...envelope,
    }));
    render(view(book));
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    expect(state.send).not.toHaveBeenCalled();
  });
  it('does not restore a late failure after the passage source was deleted', async () => {
    let rejectSend!: (error: Error) => void;
    state.send.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const book = 'late-failure';
    const { rerender } = render(view(book));
    act(() => queueSourceLearningQuestion(makeRequest(book)));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    state.sources = [{ ...readySource, id: 'other' }];
    rerender(view(book));
    await act(async () => { rejectSend(new Error('Failed')); });
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    expect(localStorage.getItem(draftKey(book))).toBeNull();
    act(() => state.retry?.(state.send.mock.calls[0][0]));
    expect(state.send).toHaveBeenCalledTimes(1);
  });
  it('submits once, scopes evidence to the passage source, and ignores other notebooks', async () => {
    render(view('book-once'));
    const request = makeRequest('book-once');
    act(() => { queueSourceLearningQuestion(request); window.dispatchEvent(new CustomEvent(SOURCE_LEARNING_QUESTION_EVENT, { detail: request })); });
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0]).toMatchObject({ notebookId: 'book-once', sourceIds: ['source-a'] });
    expect(state.send.mock.calls[0][0].content).toContain('then wait for my answer');
    act(() => queueSourceLearningQuestion(makeRequest('other-book')));
    expect(state.send).toHaveBeenCalledTimes(1);
  });
  it('consumes a queued mobile action after chat mounts', async () => {
    queueSourceLearningQuestion(makeRequest('book-mobile'));
    render(view('book-mobile'));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
  });
  it('keeps a processing source question visible until the source is ready', async () => {
    state.sources = [{ ...readySource, processing_status: 'processing', content: '' }];
    const { rerender } = render(view('book-unavailable'));
    act(() => queueSourceLearningQuestion(makeRequest('book-unavailable')));
    expect(state.send).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
    state.sources = [readySource];
    rerender(view('book-unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].sourceIds).toEqual(['source-a']);
  });
  it('keeps a question as a draft while another response is running', () => {
    state.busy = true;
    render(view('book-busy'));
    act(() => queueSourceLearningQuestion(makeRequest('book-busy')));
    expect(state.send).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
  });
  it('restores a failed request and retains its source on manual retry', async () => {
    state.send.mockRejectedValueOnce(new Error('Provider unavailable'));
    render(view('book-fail'));
    act(() => queueSourceLearningQuestion(makeRequest('book-fail')));
    await waitFor(() => expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.'));
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].sourceIds).toEqual(['source-a']);
  });
  it('restores only the learner question after an audio question fails and keeps context on retry', async () => {
    state.send.mockRejectedValueOnce(new Error('Provider unavailable')).mockResolvedValueOnce({});
    render(view('book-audio-fail'));
    const question = 'Why is the cave important?';
    const request = {
      listener, notebookId: 'book-audio-fail', sourceId: 'source-a', sourceTitle: 'The Republic',
      chapterId: 'chapter-1', chapterIndex: 0, chapterTitle: 'Book I',
      timeSeconds: 754, question,
    };

    act(() => window.dispatchEvent(new CustomEvent(AUDIO_LISTENING_QUESTION_EVENT, { detail: request })));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    const failedRequest = state.send.mock.calls[0][0];
    expect(failedRequest.content).toContain('[Audio listening context:');
    expect(failedRequest.content).toContain('[Reader position:');
    await waitFor(() => expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toBe(question));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].content).toBe(failedRequest.content);
  });
  it('keeps ordinary follow-up questions scoped to the last audiobook chapter after leaving Studio', async () => {
    readerWorkspace.getState().setReadingContext('book-followup', {
      audiobookId: 'render-1', sourceId: 'source-a', bookTitle: 'The Republic',
      chapterId: 'notes', chapterIndex: 1, chapterCount: 2,
      chapterTitle: 'Transcriber’s Notes', progressPercent: 42, isPlaying: false,
    });
    const { rerender } = render(view('book-followup'));
    fireEvent.change(screen.getByLabelText('Learning draft'), {
      target: { value: 'What do these notes say?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));

    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].sourceIds).toEqual(['source-a']);
    expect(state.send.mock.calls[0][0].content).toContain('Transcriber’s Notes');

    state.reader = 'other';
    rerender(view('book-followup'));
    fireEvent.change(screen.getByLabelText('Learning draft'), { target: { value: 'Explain the notes?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].content).toBe('Explain the notes?');
  });
  it('clears the restored failure after a successful toast retry without erasing a newer draft', async () => {
    state.send.mockRejectedValueOnce(new Error('Provider unavailable')).mockResolvedValueOnce({});
    render(view('book-toast-retry'));
    const input = screen.getByLabelText('Learning draft');
    fireEvent.change(input, { target: { value: 'Original question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe('Original question'));
    expect(screen.getByText('Your draft was restored. Retry without retyping it.')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'A newer question' } });
    const failedRequest = state.send.mock.calls[0][0];
    expect(state.retry).toBeTypeOf('function');
    act(() => state.retry!(failedRequest));

    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('Your draft was restored. Retry without retyping it.')).toBeNull());
    expect(state.send.mock.calls[1][0]).toEqual(failedRequest);
    expect((input as HTMLTextAreaElement).value).toBe('A newer question');
    expect(localStorage.getItem(draftKey('book-toast-retry'))).toBe('A newer question');
  });
  it('ignores passage requests after the notebook has lost all sources', () => {
    state.sources = [];
    render(view('book-empty', false));
    act(() => queueSourceLearningQuestion(makeRequest('book-empty')));
    expect(screen.queryByLabelText('Learning draft')).toBeNull();
    expect(localStorage.getItem(draftKey('book-empty'))).toBeNull();
    expect(state.send).not.toHaveBeenCalled();
  });
  it('restores a blocked passage draft after remount and retries with its original source', async () => {
    state.busy = true;
    const first = render(view('book-remount'));
    act(() => queueSourceLearningQuestion(makeRequest('book-remount')));
    expect(JSON.parse(localStorage.getItem(draftKey('book-remount'))!)).toMatchObject({ sourceId: 'source-a', notebookId: 'book-remount' });
    first.unmount();
    state.busy = false;
    render(view('book-remount'));
    expect(state.send).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].sourceIds).toEqual(['source-a']);
    await waitFor(() => expect(localStorage.getItem(draftKey('book-remount'))).toBeNull());
  });
  it('rechecks source availability on a failed draft restored after remount', async () => {
    state.send.mockRejectedValueOnce(new Error('Provider unavailable'));
    const first = render(view('book-retry-remount'));
    act(() => queueSourceLearningQuestion(makeRequest('book-retry-remount')));
    await waitFor(() => expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.'));
    first.unmount();
    state.sources = [{ ...readySource, id: 'other-source' }];
    const restored = render(view('book-retry-remount'));
    expect(screen.getByLabelText('Learning draft')).toHaveValue('');
    expect(localStorage.getItem(draftKey('book-retry-remount'))).toBeNull();
    state.sources = [readySource];
    restored.rerender(view('book-retry-remount'));
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    expect(state.send).toHaveBeenCalledTimes(1);
  });
  it('keeps saved passage scope isolated between notebooks', () => {
    state.busy = true;
    const first = render(view('book-isolated-a'));
    act(() => queueSourceLearningQuestion(makeRequest('book-isolated-a')));
    const saved = localStorage.getItem(draftKey('book-isolated-a'))!;
    first.unmount();
    // Even a misplaced envelope cannot hydrate another notebook's question or scope.
    localStorage.setItem(draftKey('book-isolated-b'), saved);
    const second = render(view('book-isolated-b'));
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toBe('');
    second.rerender(view('book-isolated-a'));
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
    expect(state.send).not.toHaveBeenCalled();
  });
  it('does not reuse restored passage scope after manual edits, even if text is changed back', async () => {
    state.busy = true;
    const first = render(view('book-edited'));
    act(() => queueSourceLearningQuestion(makeRequest('book-edited')));
    first.unmount();
    state.busy = false;
    render(view('book-edited'));
    const input = screen.getByLabelText('Learning draft');
    const original = (input as HTMLTextAreaElement).value;
    fireEvent.change(input, { target: { value: 'A different question' } });
    fireEvent.change(input, { target: { value: original } });
    expect(localStorage.getItem(draftKey('book-edited'))).toBe(original);
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].sourceIds).toBeUndefined();
  });
  it('recovers an in-flight passage question after reload without automatically resending it', async () => {
    state.send.mockImplementationOnce(() => new Promise(() => {}));
    const first = render(view('book-pending'));
    act(() => queueSourceLearningQuestion(makeRequest('book-pending')));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(JSON.parse(localStorage.getItem(draftKey('book-pending'))!)).toMatchObject({ sourceId: 'source-a' });
    first.unmount();
    render(view('book-pending'));
    expect(state.send).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].sourceIds).toEqual(['source-a']);
  });
  it('preserves a newer passage draft and its scope when the previous request fails', async () => {
    let rejectFirst!: (error: Error) => void;
    state.send.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    state.sources = [readySource, { ...readySource, id: 'source-b', title: 'Plants', content: 'Plants use light.' }];
    const first = render(view('book-overlap'));
    act(() => queueSourceLearningQuestion(makeRequest('book-overlap')));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    const newer = createSourceLearningQuestion('book-overlap', { citation_id: 2, source_id: 'source-b', source_title: 'Plants', source_type: 'text', chunk_lines_from: 1, chunk_lines_to: 1 }, 'Plants use light.', 'practice', listener)!;
    act(() => queueSourceLearningQuestion(newer));
    await act(async () => { rejectFirst(new Error('Provider unavailable')); });
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Plants use light.');
    expect(JSON.parse(localStorage.getItem(draftKey('book-overlap'))!)).toMatchObject({ sourceId: 'source-b' });
    first.unmount();
    render(view('book-overlap'));
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0]).toMatchObject({ sourceIds: ['source-b'], content: expect.stringContaining('Plants use light.') });
  });
  it('preserves a newer scoped passage draft when an ordinary chat request fails', async () => {
    let rejectFirst!: (error: Error) => void;
    state.send.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    render(view('book-ordinary-overlap'));
    fireEvent.change(screen.getByLabelText('Learning draft'), { target: { value: 'My ordinary question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    act(() => queueSourceLearningQuestion(makeRequest('book-ordinary-overlap')));
    await act(async () => { rejectFirst(new Error('Provider unavailable')); });
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toContain('Cells use energy.');
    expect(JSON.parse(localStorage.getItem(draftKey('book-ordinary-overlap'))!)).toMatchObject({ sourceId: 'source-a' });
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(2));
    expect(state.send.mock.calls[1][0].sourceIds).toEqual(['source-a']);
  });
  it('does not restore an old failed passage into a different notebook draft', async () => {
    let rejectFirst!: (error: Error) => void;
    state.send.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    localStorage.setItem(draftKey('book-next'), 'My next notebook question');
    const current = render(view('book-previous'));
    act(() => queueSourceLearningQuestion(makeRequest('book-previous')));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    current.rerender(view('book-next'));
    await act(async () => { rejectFirst(new Error('Provider unavailable')); });
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toBe('My next notebook question');
    expect(localStorage.getItem(draftKey('book-next'))).toBe('My next notebook question');
    expect(JSON.parse(localStorage.getItem(draftKey('book-previous'))!)).toMatchObject({ sourceId: 'source-a', notebookId: 'book-previous' });
  });
  it('continues to hydrate ordinary legacy text drafts without passage scope', async () => {
    localStorage.setItem(draftKey('book-legacy'), 'What are cells?');
    render(view('book-legacy'));
    expect((screen.getByLabelText('Learning draft') as HTMLTextAreaElement).value).toBe('What are cells?');
    fireEvent.click(screen.getByRole('button', { name: 'Send draft' }));
    await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    expect(state.send.mock.calls[0][0].sourceIds).toBeUndefined();
  });
});
