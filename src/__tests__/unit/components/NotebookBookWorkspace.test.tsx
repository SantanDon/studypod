import React, { useContext } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BookWorkspace, NotebookBookWorkspace } from '@/components/notebook/NotebookBookWorkspace';

vi.mock('@/components/notebook/AudiobookView', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <>
      <input type="checkbox" aria-label="Selected section" />
      <button onClick={onClose}>Back</button>
    </>
  ),
}));

function StudioSlot() {
  const workspace = useContext(BookWorkspace)!;
  return workspace.active === 'studio'
    ? <button onClick={() => workspace.select('audiobook')}>Open book</button>
    : <div ref={workspace.attach} />;
}

it('keeps the editor across layout replacements and resets it when closed', async () => {
  const view = (layout: string) => (
    <NotebookBookWorkspace notebookId="book">
      <StudioSlot key={layout} />
    </NotebookBookWorkspace>
  );
  const { rerender } = render(view('desktop'));
  fireEvent.click(screen.getByText('Open book'));
  const section = await screen.findByRole('checkbox');
  fireEvent.click(section);
  section.focus();
  for (const layout of ['mobile', 'desktop']) {
    rerender(view(layout));
    expect(screen.getByRole('checkbox')).toBe(section);
    expect(section).toBeChecked();
    expect(section).toHaveFocus();
  }
  fireEvent.click(screen.getByText('Back'));
  fireEvent.click(screen.getByText('Open book'));
  expect(await screen.findByRole('checkbox')).not.toBeChecked();
});
