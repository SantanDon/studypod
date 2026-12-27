import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SourcesSidebar from '@/components/notebook/SourcesSidebar';

const mocks = vi.hoisted(() => ({
  recover: vi.fn(), canExtract: vi.fn(() => false), refreshStatus: vi.fn(),
  session: null as { access_token: string } | null,
}));
vi.mock('@/hooks/useSources', () => ({
  useSources: () => ({
    sources: [
      { id: 'video', title: 'Lecture', type: 'youtube', processing_status: 'degraded',
        metadata: JSON.stringify({ videoId: 'dQw4w9WgXcQ', transcriptStatus: 'metadata_only' }) },
      { id: 'ready', title: 'Ready', type: 'youtube', processing_status: 'completed',
        metadata: { transcriptStatus: 'partial', transcriptLineCount: 3, timestampedTranscript: true, transcriptProvider: 'whisper-local', extractedBy: 'paste' } },
    ],
  }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ session: mocks.session }) }));
vi.mock('@/hooks/useGuest', () => ({ useGuest: () => ({}) }));
vi.mock('@/hooks/useSourceDelete', () => ({ useSourceDelete: () => ({}) }));
vi.mock('@/hooks/useWebsiteProcessing', () => ({ useWebsiteProcessing: () => ({}) }));
vi.mock('@/hooks/useDocumentProcessing', () => ({ useDocumentProcessing: () => ({}) }));
vi.mock('@/hooks/useDocuments', () => ({ useDocuments: () => ({}) }));
vi.mock('@/components/notebook/AddSourcesDialog', () => ({ default: () => null }));
vi.mock('@/components/notebook/RenameSourceDialog', () => ({ default: () => null }));
vi.mock('@/hooks/useYoutubeProcessing', () => ({ useYoutubeProcessing: () => ({ recoverYoutubeTranscript: mocks.recover }) }));
vi.mock('@/hooks/useUsageLimits', () => ({ useUsageLimits: () => ({ ...mocks, status: { remaining: 0 } }) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.session = null; });
describe('saved YouTube transcript', () => {
  it('credits Whisper on older transcripts and keeps caption help available after reopening', async () => {
    render(<SourcesSidebar notebookId="book" hasSource />);
    expect(screen.getByText('Timestamped')).toHaveAttribute('title', 'Transcribed locally with Whisper. 3 caption lines.');
    const button = screen.getByRole('button', { name: /Add transcript for Lecture/ });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(button).toHaveFocus());
    fireEvent.click(button);
    expect(screen.getByLabelText('Video transcript')).toHaveAccessibleDescription(/Show transcript/);
    expect(screen.getByRole('link', { name: /Open video on YouTube/ })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(screen.getByLabelText(/Transcribe a recording/)).toBeEnabled();
    expect(screen.getByLabelText(/Import a transcript file/)).toBeEnabled();
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'Escape'])('returns focus without saving on %s', async (action) => {
    render(<SourcesSidebar notebookId="book" hasSource />);
    expect(screen.getByText('Needs transcript')).toBeVisible();
    expect(screen.getByText('1 video transcript ready')).toHaveAttribute('role', 'status');
    expect(screen.getByText('Timestamped')).toBeVisible();
    const button = screen.getByRole('button', { name: /Add transcript for/ });
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Add transcript' })).toBeVisible();
    expect(screen.queryByLabelText('YouTube video URL')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Find captions' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Video transcript'), { target: { value: 'draft' } });
    if (action === 'Cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    else fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(button).toHaveFocus());
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it.each(['guest', 'account'])('accepts a %s transcript at zero quota and requires consent for account storage', async (mode) => {
    if (mode === 'account') mocks.session = { access_token: 'fixture' };
    mocks.recover.mockResolvedValue(true);
    render(<SourcesSidebar notebookId="book" hasSource />);
    fireEvent.click(screen.getByRole('button', { name: 'Add transcript for Lecture' }));
    const save = screen.getByRole('button', { name: 'Save transcript' });
    fireEvent.change(screen.getByLabelText('Video transcript'), { target: { value: '0:03 Good morning' } });
    if (mode === 'account') {
      expect(save).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', { name: /Save the link/ }));
    }
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.recover).toHaveBeenCalledWith('video', 'book', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', '0:03 Good morning', undefined);
    expect(mocks.canExtract).not.toHaveBeenCalled();
    expect(mocks.refreshStatus).not.toHaveBeenCalled();
  });
});
