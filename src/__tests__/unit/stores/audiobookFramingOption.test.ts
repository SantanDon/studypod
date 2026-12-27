import { beforeEach, describe, expect, it, vi } from 'vitest';
import { audiobookWorkspace } from '@/stores/audiobookStore';

const readerWorkspace = audiobookWorkspace(JSON.stringify(['account', 'reader']));

beforeEach(() => {
  localStorage.clear();
  readerWorkspace.setState({ includeFraming: false, currentBookId: null });
});

describe('audiobook framing preference', () => {
  it('defaults to faithful source-only narration and persists explicit opt-in', () => {
    expect(readerWorkspace.getState().includeFraming).toBe(false);

    readerWorkspace.getState().setIncludeFraming(true);

    expect(readerWorkspace.getState().includeFraming).toBe(true);
    const saved = JSON.parse(localStorage.getItem(readerWorkspace.persist.getOptions().name) || '{}');
    expect(saved.state.includeFraming).toBe(true);
  });
});

describe('audiobook book selection', () => {
  it('does not publish a store update when clearing an already empty selection', () => {
    const listener = vi.fn();
    const unsubscribe = readerWorkspace.subscribe(listener);

    readerWorkspace.getState().setCurrentBookId(null);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
