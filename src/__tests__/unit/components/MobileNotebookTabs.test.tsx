import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MobileNotebookTabs from '@/components/notebook/MobileNotebookTabs';

vi.mock('@/components/notebook/ChatArea', () => ({ default: () => null }));
vi.mock('@/components/notebook/SourcesSidebar', () => ({
  default: ({ onReturnToCitationOrigin }: { onReturnToCitationOrigin: () => void }) =>
    <button onClick={onReturnToCitationOrigin}>Back to Studio</button>,
}));
const episode = vi.hoisted(() => ({ ready: true }));
vi.mock('@/components/notebook/StudioSidebar', () => ({
  default: ({ onCitationClick }: { onCitationClick: () => void }) => (
    <>
      <button>Play</button>
      {episode.ready && (
        <details>
          <summary>Questions and source passages</summary>
          <button data-podcast-passage="first" onClick={onCitationClick}>First quote</button>
          <button data-podcast-passage="second" onClick={onCitationClick}>Second quote</button>
        </details>
      )}
    </>
  ),
}));

afterEach(() => { cleanup(); episode.ready = true; });

async function returnToLoadingEpisode() {
  const user = userEvent.setup();
  const view = render(<MobileNotebookTabs hasSource notebookId="a" />);
  const studio = screen.getByRole('tab', { name: 'Studio' });
  await user.click(studio);
  await user.click(await screen.findByText('Questions and source passages'));
  screen.getByText('Second quote').focus();
  await user.keyboard('{Enter}');
  expect(screen.queryByText('Play')).toBeNull();
  episode.ready = false;
  screen.getByText('Back to Studio').focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(document.activeElement).toBe(studio));
  return () => {
    episode.ready = true;
    view.rerender(<MobileNotebookTabs hasSource notebookId="a" />);
  };
}

describe('Back to Studio', () => {
  it('reopens the disclosure and returns to the same quote after the episode remounts', async () => {
    const ready = await returnToLoadingEpisode();
    ready();
    const quote = screen.getByText('Second quote');
    await waitFor(() => expect(document.activeElement).toBe(quote));
    expect(quote.closest('details')?.open).toBe(true);
  });

  it('does not interrupt a listener who has already moved to another control', async () => {
    const ready = await returnToLoadingEpisode();
    const play = screen.getByText('Play');
    play.focus();
    ready();
    const quote = await screen.findByText('Second quote');
    expect(document.activeElement).toBe(play);
    expect(quote.closest('details')?.open).toBe(false);
  });
});
