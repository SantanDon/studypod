import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CaptureButtons from '@/components/notebook/CaptureButtons';
import TaskPulse from '@/components/notebook/TaskPulse';

const state = vi.hoisted(() => ({
  ready: false, isAuthenticated: false, createTaskAsync: vi.fn(), createNoteAsync: vi.fn(),
}));
vi.mock('@/hooks/useTasks', () => ({ useTasks: () => ({ ...state, isLoading: !state.ready }) }));
vi.mock('@/hooks/useNotes', () => ({ useNotes: () => state }));

function panel() {
  return <>
    <CaptureButtons content="The class used 17 blue trays." notebookId="garden" />
    <TaskPulse notebookId="garden" />
  </>;
}

describe('Saving chat answers', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    state.ready = state.isAuthenticated = false;
  });

  it('does not offer a save destination while identity is loading', () => {
    state.isAuthenticated = true;
    render(panel());
    expect(screen.queryByRole('button', { name: /Save response/ })).toBeNull();
  });

  it('offers a local note to guests without advertising an unavailable task action', () => {
    state.ready = true;
    render(panel());
    expect(screen.queryByRole('button', { name: 'Save response as task' })).toBeNull();
    expect(screen.queryByText(/Save as task/i)).toBeNull();
    expect(screen.getByText(/Sign in to save/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save response as note' }));
    expect(state.createNoteAsync).toHaveBeenCalledWith(expect.objectContaining({
      content: 'The class used 17 blue trays.', source_type: 'ai_response',
    }));
  });

  it('offers both actions when signed in and removes task access on sign-out', () => {
    state.ready = state.isAuthenticated = true;
    const view = render(panel());
    expect(screen.getByText(/Select “Save as task”/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save response as note' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save response as task' }));
    expect(state.createTaskAsync).toHaveBeenCalledWith({ content: 'The class used 17 blue trays.', priority: 'medium' });
    state.isAuthenticated = false;
    view.rerender(panel());
    expect(screen.queryByRole('button', { name: 'Save response as task' })).toBeNull();
  });
});
