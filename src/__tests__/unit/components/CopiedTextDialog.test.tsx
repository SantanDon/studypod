import { buildManualYouTubeTranscript } from '@/lib/extraction/manualYouTubeTranscript';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import CopiedTextDialog from '@/components/notebook/CopiedTextDialog';

const { pasteTextAsSource } = vi.hoisted(() => ({ pasteTextAsSource: vi.fn() }));
vi.mock('@/hooks/useTextPaste', () => ({
  useTextPaste: () => ({ pasteTextAsSource, isProcessing: false }),
}));

it('adds a manual transcript without changing supplied timestamps or assigning missing ones', async () => {
  pasteTextAsSource.mockResolvedValue(true);
  const onOpenChange = vi.fn();
  render(
    <CopiedTextDialog open onOpenChange={onOpenChange} notebookId="notebook-1" transcriptSource={{ id: "source-1", title: "Class lecture", url: "https://www.youtube.com/watch?v=abcdefghijk" }} />,
  );

  expect(screen.getByRole('dialog', { name: 'Paste transcript' })).toBeInTheDocument();
  expect(screen.getByLabelText('Title')).toHaveValue('Class lecture transcript');
  expect(screen.queryByRole('button', { name: 'Try a sample' })).toBeNull();

  const transcript = '[01:37.350] The river crosses a floodplain.\nThis second sentence has no timestamp.';
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: transcript } });
  fireEvent.click(screen.getByRole('button', { name: 'Add transcript' }));

  expect(pasteTextAsSource).toHaveBeenCalledWith(
    transcript, 'notebook-1', 'Class lecture transcript', expect.any(Function),
    expect.objectContaining({ id: 'source-1', url: 'https://www.youtube.com/watch?v=abcdefghijk' }),
  );
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('retains only explicitly timed lines in a source linked to the original video', () => {
  const transcript = buildManualYouTubeTranscript(
    '[01:37.350] The river crosses a floodplain.\nThis line has no time.',
    { id: 'source-1', url: 'https://youtu.be/abcdefghijk' },
  );
  expect(transcript).toMatchObject({
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
    metadata: {
      originalYoutubeSourceId: 'source-1',
      transcriptProvider: 'manual',
      transcriptStatus: 'partial',
      transcriptSegments: [{ text: 'The river crosses a floodplain.', offset: 97350, duration: 0 }],
      providerCapabilities: { seekableCitations: true },
    },
  });
  expect(buildManualYouTubeTranscript('No timestamps here.', {
    id: 'source-1', url: transcript.url,
  }).metadata.providerCapabilities.seekableCitations).toBe(false);
});
