import { beforeEach, describe, expect, it } from 'vitest';
import { audiobookWorkspace } from '@/stores/audiobookStore';

const readerWorkspace = audiobookWorkspace(JSON.stringify(['account', 'reader']));

const readingContext = {
  audiobookId: 'audio-1',
  sourceId: 'source-1',
  bookTitle: 'The Long Road',
  chapterId: 'chapter-3',
  chapterIndex: 2,
  chapterCount: 8,
  chapterTitle: 'A New Start',
  progressPercent: 24,
  isPlaying: false,
};

beforeEach(() => {
  localStorage.clear();
  readerWorkspace.setState({ readingContextByNotebook: {} });
});

describe('audiobook reading context persistence', () => {
  it('persists validated reading context so chapter prompts survive reload', () => {
    readerWorkspace.getState().setReadingContext('notebook-1', readingContext);

    expect(readerWorkspace.getState().readingContextByNotebook['notebook-1']).toEqual(readingContext);
    const saved = JSON.parse(localStorage.getItem(readerWorkspace.persist.getOptions().name) || '{}');
    expect(saved.version).toBe(6);
    expect(saved.state.readingContextByNotebook).toEqual({ 'notebook-1': readingContext });
  });

  it('restores same-version context during hydration', async () => {
    localStorage.setItem(readerWorkspace.persist.getOptions().name, JSON.stringify({
      state: {
        selectedVoice: 'immersive_narrator',
        selectedStyle: 'auto',
        outputFormat: 'mp3',
        selectedProvider: 'kokoro',
        notebookId: 'notebook-1',
        jobs: {},
        pronunciationsByBook: {},
        readingContextByNotebook: { 'notebook-1': readingContext },
      },
      version: 6,
    }));

    await readerWorkspace.persist.rehydrate();

    expect(readerWorkspace.getState().readingContextByNotebook).toEqual({ 'notebook-1': readingContext });
    const saved = JSON.parse(localStorage.getItem(readerWorkspace.persist.getOptions().name) || '{}');
    expect(saved.version).toBe(6);
    expect(saved.state.readingContextByNotebook).toEqual({ 'notebook-1': readingContext });
  });

  it('discards older saved context until the current player validates it', async () => {
    localStorage.setItem(readerWorkspace.persist.getOptions().name, JSON.stringify({
      state: { notebookId: 'notebook-1', readingContextByNotebook: { 'notebook-1': readingContext } },
      version: 5,
    }));

    await readerWorkspace.persist.rehydrate();

    expect(readerWorkspace.getState().readingContextByNotebook).toEqual({});
  });
});
