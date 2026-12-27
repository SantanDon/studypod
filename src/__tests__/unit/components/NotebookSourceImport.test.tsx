import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotebookSourceImport } from '@/components/notebook/NotebookSourceImport';
import { useOpenSourceImport } from '@/components/notebook/sourceImportContext';

const state = vi.hoisted(() => ({ owner: 'one', finished: vi.fn(), finish: () => {} }));
vi.mock('@/hooks/useSourceOwner', () => ({
  useSourceOwner: () => ({ owner: { kind: 'guest', id: state.owner } }),
}));
vi.mock('@/components/notebook/AddSourcesDialog', async () => {
  const { useEffect } = await import('react');
  return {
    default: function MockSourcesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
      useEffect(() => {
        let active = true;
        state.finish = () => { if (active) state.finished(); };
        return () => { active = false; };
      }, []);
      return open ? <button onClick={() => onOpenChange(false)}>Upload</button> : null;
    },
  };
});

function Entry() {
  return <button onClick={useOpenSourceImport()}>Add source</button>;
}

function page(tab: string, id = 'book') {
  return <NotebookSourceImport notebookId={id}><Entry key={tab} /></NotebookSourceImport>;
}

function pickFile() {
  fireEvent.click(screen.getByText('Add source'));
  fireEvent.click(screen.getByText('Upload'));
  expect(screen.queryByText('Upload')).toBeNull();
  return state.finish;
}

describe('Notebook source import lifetime', () => {
  beforeEach(() => { state.owner = 'one'; state.finished.mockClear(); });

  it('keeps an upload alive after closing the picker and changing tabs', () => {
    const ui = render(page('sources'));
    const finish = pickFile();
    ui.rerender(page('chat'));
    finish();
    expect(state.finished).toHaveBeenCalledOnce();
  });

  it.each(['owner', 'notebook'])('retires previous callbacks when changing %s', change => {
    const ui = render(page('sources'));
    const finish = pickFile();
    if (change === 'owner') state.owner = 'two';
    ui.rerender(page('sources', change === 'notebook' ? 'new' : 'book'));
    finish();
    expect(state.finished).not.toHaveBeenCalled();
    pickFile()();
    expect(state.finished).toHaveBeenCalledOnce();
  });
});
