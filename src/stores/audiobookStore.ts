import { createStore } from 'zustand';
import { persist } from 'zustand/middleware';

export type AudiobookJobStatus = 'processing' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface PronunciationEntry {
  term: string;
  pronunciation: string;
}

export interface AudiobookJob {
  jobId: string;
  renderId?: string;
  notebookId: string;
  bookId: string;
  bookTitle: string;
  bookFileName: string;
  status: AudiobookJobStatus;
  renderStatus?: string;
  cancelling?: boolean;
  workerActive?: boolean;
  phase?: string;
  progress: number;
  url?: string;
  playbackManifestUrl?: string;
  error?: string;
  outputFormat: 'mp3' | 'm4b' | 'wav';
  provider: string;
  voice: string;
  requestedStyle?: string;
  style: string;
  literaryDirection?: {
    recommendedPreset?: string;
    confidence?: number;
    rationale?: string;
  };
  pronunciationCount?: number;
  chapterCount?: number;
  completedChapters?: number;
  availableChapterCount?: number;
  cachedChapters?: number;
  canPlay?: boolean;
  resumed?: boolean;
  reused?: boolean;
  activeChunk?: number;
  activeChunkCount?: number;
  activeSegmentKind?: string | null;
  cachedAudioChunks?: number;
  estimatedDurationMinutes?: number;
  durationSeconds?: number;
  fileSizeBytes?: number;
  activeChapterTitle?: string | null;
  startedAt?: string;
  completedAt?: string;
}

export interface AudiobookReadingContext {
  audiobookId?: string;
  sourceId?: string;
  bookTitle?: string;
  chapterId?: string;
  chapterIndex: number;
  chapterCount?: number;
  chapterTitle?: string;
  progressPercent?: number;
  isPlaying: boolean;
}

interface AudiobookState {
  selectedVoice: string;
  selectedStyle: string;
  outputFormat: 'mp3' | 'm4b' | 'wav';
  includeFraming: boolean;
  selectedProvider: string;
  isGenerating: boolean;
  currentChapterId: string | null;
  currentBookId: string | null;
  notebookId: string | null;
  jobs: Record<string, AudiobookJob>;
  pronunciationsByBook: Record<string, PronunciationEntry[]>;
  readingContextByNotebook: Record<string, AudiobookReadingContext>;
  setReadingContext: (notebookId: string, context: AudiobookReadingContext | null) => void;

  setSelectedVoice: (voice: string) => void;
  setSelectedStyle: (style: string) => void;
  setOutputFormat: (format: 'mp3' | 'm4b' | 'wav') => void;
  setIncludeFraming: (include: boolean) => void;
  setSelectedProvider: (provider: string) => void;
  setGenerating: (isGenerating: boolean) => void;
  setCurrentChapterId: (id: string | null) => void;
  setCurrentBookId: (id: string | null) => void;
  setNotebookId: (id: string | null) => void;
  setPronunciations: (bookId: string, entries: PronunciationEntry[]) => void;
  upsertJob: (job: AudiobookJob) => void;
  updateJob: (bookId: string, updates: Partial<AudiobookJob>, expectedJobId?: string) => void;
  clearJob: (bookId: string, expectedJobId?: string) => void;
}

const createWorkspace = (name: string | null) => createStore<AudiobookState>()(
  persist(
    (set) => ({
      selectedVoice: 'immersive_narrator',
      selectedStyle: 'auto',
      outputFormat: 'mp3',
      includeFraming: false,
      selectedProvider: 'kokoro',
      isGenerating: false,
      currentChapterId: null as string | null,
      currentBookId: null as string | null,
      notebookId: null as string | null,
      jobs: {},
      pronunciationsByBook: {},
      readingContextByNotebook: {},
      setReadingContext: (notebookId, context) => set((state) => {
        const readingContextByNotebook = { ...state.readingContextByNotebook };
        if (context) readingContextByNotebook[notebookId] = context;
        else delete readingContextByNotebook[notebookId];
        return { readingContextByNotebook };
      }),

      setSelectedVoice: (voice) => set({ selectedVoice: voice }),
      setSelectedStyle: (style) => set({ selectedStyle: style }),
      setOutputFormat: (format) => set({ outputFormat: format }),
      setIncludeFraming: (include) => set({ includeFraming: include }),
      setSelectedProvider: (provider) => set({ selectedProvider: provider }),
      setGenerating: (isGenerating) => set({ isGenerating }),
      setCurrentChapterId: (id) => set({ currentChapterId: id }),
      setCurrentBookId: (id) => set((state) =>
        state.currentBookId === id ? state : { currentBookId: id },
      ),
      setNotebookId: (id) => set({ notebookId: id }),
      setPronunciations: (bookId, entries) => set((state) => ({
        pronunciationsByBook: { ...state.pronunciationsByBook, [bookId]: entries },
      })),
      upsertJob: (job) => set((state) => ({ jobs: { ...state.jobs, [job.bookId]: job } })),
      updateJob: (bookId, updates, expectedJobId) => set((state) => {
        const existing = state.jobs[bookId];
        if (!existing || (expectedJobId !== undefined && existing.jobId !== expectedJobId)) return state;
        return { jobs: { ...state.jobs, [bookId]: { ...existing, ...updates } } };
      }),
      clearJob: (bookId, expectedJobId) => set((state) => {
        if (expectedJobId !== undefined && state.jobs[bookId]?.jobId !== expectedJobId) return state;
        const jobs = { ...state.jobs };
        delete jobs[bookId];
        return { jobs };
      }),
    }),
    {
      name: name ?? 'unresolved',
      ...(name ? {} : { storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }),
      version: 6,
      migrate: (persisted, version) => {
        const state = (persisted || {}) as Partial<AudiobookState>;
        return {
          ...state,
          selectedStyle: version < 2 && state.selectedStyle === 'immersive' ? 'auto' : state.selectedStyle || 'auto',
          pronunciationsByBook: state.pronunciationsByBook || {},
          // Only contexts written by the current version persist. The player
          // republishes context after validating the manifest and chapter.
          readingContextByNotebook: version < 6 ? {} : state.readingContextByNotebook || {},
        } as AudiobookState;
      },
      partialize: (state) => ({
        selectedVoice: state.selectedVoice,
        selectedStyle: state.selectedStyle,
        outputFormat: state.outputFormat,
        includeFraming: state.includeFraming,
        selectedProvider: state.selectedProvider,
        notebookId: state.notebookId,
        jobs: state.jobs,
        pronunciationsByBook: state.pronunciationsByBook,
        readingContextByNotebook: state.readingContextByNotebook,
      }),
    },
  ),
);

// A callback retains its original store even if another listener opens the same
// notebook before the request finishes. Never claim the old ownerless record.
const workspaces = new Map<string, ReturnType<typeof createWorkspace>>();

export function audiobookWorkspace(listener: string | null) {
  if (!listener || typeof window === 'undefined') return createWorkspace(null);
  const name = 'studypod:audiobook-workspace:' + listener;
  let store = workspaces.get(name);
  if (!store) {
    store = createWorkspace(name);
    workspaces.set(name, store);
  }
  return store;
}
