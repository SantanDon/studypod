import { renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useNotebookLayout } from '@/hooks/useNotebookLayout';

it('retains the dialog tree through resizes and switches when the last dialog closes', async () => {
  const { result, rerender } = renderHook(useNotebookLayout, { initialProps: true });
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.dataset.state = 'open';
  const child = dialog.cloneNode() as HTMLElement;
  document.body.append(dialog, child);
  try {
    rerender(false);
    expect(result.current).toBe(true);
    child.remove();
    await Promise.resolve();
    expect(result.current).toBe(true);
    dialog.dataset.state = 'closed';
    await waitFor(() => expect(result.current).toBe(false));
    rerender(true);
    expect(result.current).toBe(true);
  } finally {
    dialog.remove();
    child.remove();
  }
});

it('cancels a pending switch if the viewport returns before close', async () => {
  const { result, rerender } = renderHook(useNotebookLayout, { initialProps: false });
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.dataset.state = 'open';
  document.body.append(dialog);
  rerender(true);
  rerender(false);
  dialog.remove();
  await Promise.resolve();
  expect(result.current).toBe(false);
});
