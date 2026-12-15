import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import YouTubeUrlInput from '@/components/notebook/YouTubeUrlInput';
const limits = vi.hoisted(() => ({ refreshStatus: vi.fn(), canExtract: vi.fn(() => true) }));
vi.mock('@/hooks/useUsageLimits', () => ({ useUsageLimits: () => ({ status: null, ...limits }) }));
describe('YouTube URL dialog', () => {
  beforeEach(() => { vi.clearAllMocks(); limits.canExtract.mockReturnValue(true); });
  it.each(['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ'])('accepts supported mobile video URL %s', async (url) => {
    const submit = vi.fn().mockResolvedValue(true);
    const close = vi.fn();
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
    fireEvent.change(screen.getByLabelText('Preferred transcript language'), { target: { value: 'fr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'fr'));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  });
  it('offers immediate recovery with the saved link intact', async () => {
    const url = 'https://youtu.be/dQw4w9WgXcQ';
    const close = vi.fn();
    const submit = vi.fn().mockResolvedValue('needs-transcript');
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
    expect(await screen.findByLabelText('Video transcript')).toBeVisible();
    expect(screen.getByLabelText('YouTube video URL')).toHaveValue(url);
    expect(close).not.toHaveBeenCalled();
  });
  it('rejects deceptive hostnames and keeps a failed retry open with its URL', async () => {
    const submit = vi.fn().mockResolvedValue(false);
    const close = vi.fn();
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    const input = screen.getByLabelText('YouTube video URL');
    fireEvent.change(input, { target: { value: 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ' } });
    expect(screen.getByRole('button', { name: 'Invalid URL' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'https://youtu.be/dQw4w9WgXcQ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
    await waitFor(() => expect(limits.refreshStatus).toHaveBeenCalled());
    expect(close).not.toHaveBeenCalled();
    expect(input).toHaveValue('https://youtu.be/dQw4w9WgXcQ');
  });
});

it('pastes captions without using the automatic extraction allowance', async () => {
  limits.canExtract.mockReturnValue(false);
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/OQ0OOzOwsJY';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: 'Paste transcript' }));
  const input = screen.getByLabelText('Video transcript');
  fireEvent.change(input, { target: { value: '1:25' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  expect(screen.getByRole('alert')).toHaveTextContent('spoken words');
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '1:25 Words' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '1:25 Words'));
});

it('previews a transcript file before saving and rejects another video', async () => {
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/I8t4ZL7ZL64';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: 'Paste transcript' }));
  const input = screen.getByLabelText(/Import a transcript file/);
  const upload = (text: string) => fireEvent.change(input, { target: { files: [new File([text], 'video.txt')] } });
  upload('YouTube transcript\nVideo ID: OQ0OOzOwsJY\nLanguage: en\nCaptions: auto-generated\n[0:08] Other');
  expect(await screen.findByRole('alert')).toHaveTextContent('different video');
  expect(screen.getByRole('button', { name: 'Add Source' })).toBeDisabled();
  upload('[0:08] Right');
  await waitFor(() => expect(screen.getByLabelText('Video transcript')).toHaveValue('[0:08] Right'));
  expect(screen.getByRole('status')).toHaveTextContent('Unverified transcript');
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '[0:08] Right'));
});
