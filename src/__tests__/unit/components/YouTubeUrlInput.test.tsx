import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import YouTubeUrlInput from '@/components/notebook/YouTubeUrlInput';
const auth = vi.hoisted(() => ({ session: null as null | { access_token: string } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth }));
const limits = vi.hoisted(() => ({
  status: null as null | { used: number; limit: number; remaining: number },
  refreshStatus: vi.fn(),
  canExtract: vi.fn(() => true),
}));
vi.mock('@/hooks/useUsageLimits', () => ({ useUsageLimits: () => limits }));
describe('YouTube URL dialog', () => {
  beforeEach(() => { vi.clearAllMocks(); limits.canExtract.mockReturnValue(true); });
  it('highlights the existing caption option for a link alone and waits for explicit submission', async () => {
    const url = 'https://youtu.be/OQ0OOzOwsJY';
    const submit = vi.fn().mockResolvedValue('needs-transcript');
    render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
    const link = screen.getByLabelText('YouTube video URL');
    const find = screen.getByRole('button', { name: 'Find captions' });
    fireEvent.change(link, { target: { value: 'https://example.com/watch' } });
    expect(screen.queryByText('Only have a link?')).toBeNull();
    fireEvent.change(link, { target: { value: url } });
    expect(find).toHaveAccessibleDescription('Only have a link?');
    expect(find).toHaveAttribute('aria-pressed', 'false');
    const words = screen.getByLabelText('Video transcript');
    fireEvent.change(words, { target: { value: '0:00 Introduction' } });
    expect(screen.queryByText('Only have a link?')).toBeNull();
    fireEvent.change(words, { target: { value: '' } });
    expect(screen.getByText('Only have a link?')).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Clip start in video/), { target: { value: '3:65' } });
    expect(screen.queryByText('Only have a link?')).toBeNull();
    fireEvent.click(find);
    expect(screen.queryByLabelText(/Clip start in video/)).toBeNull();
    expect(find).toHaveAttribute('aria-pressed', 'true');
    expect(submit).not.toHaveBeenCalled();
    expect(limits.canExtract).not.toHaveBeenCalled();
    const add = screen.getByRole('button', { name: 'Add Source' });
    expect(add).toHaveAccessibleDescription(/link is saved without a transcript/i);
    fireEvent.click(add);
    expect(await screen.findByText('Show transcript')).toBeVisible();
    expect(submit).toHaveBeenCalledExactlyOnceWith(url, 'en');
    expect(screen.queryByText('Only have a link?')).toBeNull();
  });
  it('does not prompt a link check when the daily limit is reached', () => {
    limits.status = { used: 3, limit: 3, remaining: 0 };
    try {
      const submit = vi.fn();
      render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
      fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: 'https://youtu.be/I8t4ZL7ZL64' } });
      expect(screen.queryByText('Only have a link?')).toBeNull();
      expect(screen.getByLabelText('Video transcript')).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Find captions' }));
      expect(screen.getByRole('button', { name: 'Limit Reached' })).toBeDisabled();
      expect(submit).not.toHaveBeenCalled();
    } finally {
      limits.status = null;
    }
  });
  it.each(['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ'])('accepts supported mobile video URL %s', async (url) => {
    const submit = vi.fn().mockResolvedValue(true);
    const close = vi.fn();
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
    fireEvent.click(screen.getByRole('button', { name: 'Find captions' }));
    fireEvent.change(screen.getByLabelText('Preferred transcript language'), { target: { value: 'fr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'fr'));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  });
  it('cancels recovery while focus is still on its trigger and removes the early listener', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    const close = vi.fn();
    const video = { url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Lecture', trigger };
    trigger.focus();
    const EarlyEscape = () => {
      React.useLayoutEffect(() => {
        fireEvent.keyDown(trigger, { key: 'Escape', isComposing: true });
        expect(close).not.toHaveBeenCalled();
        fireEvent.keyDown(trigger, { key: 'Escape' });
        expect(trigger).toHaveFocus();
      }, []);
      return null;
    };
    const { unmount } = render(<>
      <YouTubeUrlInput open savedVideo={video} onOpenChange={close} onSubmit={vi.fn()} />
      <EarlyEscape />
    </>);
    try {
      expect(close).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      unmount();
      fireEvent.keyDown(trigger, { key: 'Escape' });
      trigger.remove();
    }
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('offers immediate recovery with the saved link intact', async () => {
    const url = 'https://youtu.be/dQw4w9WgXcQ';
    const close = vi.fn();
    const submit = vi.fn().mockResolvedValue('needs-transcript');
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
    expect(screen.getByRole('button', { name: 'Recording or text' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('Video transcript'), { target: { value: '0:15 Preserve these notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find captions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
    expect(await screen.findByLabelText('Video transcript')).toHaveValue('0:15 Preserve these notes');
    expect(screen.getByLabelText('YouTube video URL')).toHaveValue(url);
    expect(screen.getByText('Show transcript')).toBeVisible();
    expect(screen.getByRole('link', { name: /Open video on YouTube/ })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(close).not.toHaveBeenCalled();
  });
  it('rejects deceptive hostnames and keeps a failed retry open with its URL', async () => {
    const submit = vi.fn().mockResolvedValue(false);
    const close = vi.fn();
    render(<YouTubeUrlInput open onOpenChange={close} onSubmit={submit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Find captions' }));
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

it('uses only nonempty cues for the count and canonical first timestamp link', () => {
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: 'https://youtu.be/OQ0OOzOwsJY?t=90&si=test' } });
  const words = screen.getByLabelText('Video transcript');
  const jump = () => screen.getByRole('link', { name: 'Check first timestamp on YouTube' });
  fireEvent.change(words, { target: { value: '0:00\n1:23\nWords\n2:05 More words\n2:10' } });
  expect(screen.getByText('2 timestamps')).toBeVisible();
  expect(jump()).toHaveAttribute('href', 'https://www.youtube.com/watch?v=OQ0OOzOwsJY&t=83s');
  expect(jump()).toHaveAttribute('rel', 'noopener noreferrer');
  fireEvent.change(words, { target: { value: '0:00 Introduction\n0:12' } });
  expect(screen.getByText('1 timestamp')).toBeVisible();
  expect(jump()).toHaveAttribute('href', 'https://www.youtube.com/watch?v=OQ0OOzOwsJY&t=0s');
  expect(screen.getByText(/Unverified transcript/)).toBeVisible();
});

it('withholds jumps on invalid timing and explains line-only citations on correction', () => {
  const submit = vi.fn();
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: 'https://www.youtube.com/watch?v=a1shYl-4msM' } });
  const words = screen.getByLabelText('Video transcript');
  const save = screen.getByRole('button', { name: 'Add Source' });
  fireEvent.change(words, { target: { value: '0:10 First\n0:05 Second' } });
  expect(screen.getByRole('alert')).toHaveTextContent('timestamps are in order');
  expect(words).toHaveAttribute('aria-invalid', 'true');
  expect(screen.queryByRole('link', { name: /Check first timestamp/ })).toBeNull();
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest('form')!);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(words, { target: { value: 'First\nSecond' } });
  expect(words).toHaveAccessibleDescription(/Text only. You can cite lines, but video jumps need timestamps/);
  expect(screen.queryByRole('link', { name: /Check first timestamp/ })).toBeNull();
  expect(save).toBeEnabled();
});

it('pastes captions without using the automatic extraction allowance', async () => {
  limits.canExtract.mockReturnValue(false);
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/OQ0OOzOwsJY';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: 'Recording or text' }));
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
  fireEvent.click(screen.getByRole('button', { name: 'Recording or text' }));
  const input = screen.getByLabelText(/Import a transcript file/);
  const upload = (text: string) => fireEvent.change(input, { target: { files: [new File([text], 'video.txt')] } });
  upload('YouTube transcript\nVideo ID: OQ0OOzOwsJY\nLanguage: en\nCaptions: auto-generated\n[0:08] Other');
  expect(await screen.findByRole('alert')).toHaveTextContent('different video');
  expect(screen.getByRole('button', { name: 'Add Source' })).toBeDisabled();
  upload('[0:08] Right');
  await waitFor(() => expect(screen.getByLabelText('Video transcript')).toHaveValue('[0:08] Right'));
  expect(screen.getByRole('status')).toHaveTextContent('Unverified transcript');
  expect(screen.getByRole('button', { name: /add source/i })).toHaveAccessibleDescription(/Unverified transcript/);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '[0:08] Right'));
});

it('blocks malformed offsets only for the recording, without changing pasted times', async () => {
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/OQ0OOzOwsJY';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  const start = screen.getByLabelText(/Clip start in video/);
  fireEvent.change(start, { target: { value: '1:60' } });
  expect(start).toHaveAttribute('aria-invalid', 'true');
  expect(start).toHaveAccessibleDescription(/minutes:seconds/);
  expect(screen.getByLabelText(/Transcribe a recording/)).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Video transcript'), { target: { value: '[0:05] Original words' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '[0:05] Original words'));
});

it.each([
  { mode: 'new', start: '', expected: '[0:03] Speech', jump: 3, excerpt: '' },
  { mode: 'saved', start: '0:00', expected: '[0:03] Speech', jump: 3, excerpt: '0:00–30:00' },
  { mode: 'new', start: '7:58', expected: '[8:01] Speech', jump: 481, excerpt: '7:58–37:58' },
  { mode: 'saved', start: '1:02:59', expected: '[1:03:02] Speech', jump: 3782, excerpt: '1:02:59–1:32:59' },
])('keeps a $mode recording at "$start" local, discards stopped jobs and reviews aligned cues before saving', async ({ mode, start, expected, jump, excerpt }) => {
  const terminate = vi.fn();
  const submit = vi.fn().mockResolvedValue(true);
  let complete: () => void = () => {};
  let duration = 1801;
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:test';
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal('Audio', class {
    duration = duration;
    onloadedmetadata?: () => void;
    set src(value: string) { if (value) this.onloadedmetadata?.(); }
    removeAttribute() {}
  });
  vi.stubGlobal('OfflineAudioContext', class {
    async decodeAudioData() {
      return { length: duration * 16000, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(2) };
    }
  });
  vi.stubGlobal('Worker', class {
    terminate = terminate;
    onmessage!: (message: { data: { words: string } }) => void;
    postMessage(samples: Float32Array) {
      expect(samples).toBeInstanceOf(Float32Array);
      complete = () => this.onmessage({ data: { words: '[0:03] Speech' } });
    }
  });
  try {
    limits.canExtract.mockReturnValue(false);
    const url = 'https://youtu.be/OQ0OOzOwsJY';
    const savedVideo = mode === 'saved' ? { url, title: 'Lecture', trigger: document.createElement('button') } : undefined;
    render(<YouTubeUrlInput open savedVideo={savedVideo} onOpenChange={vi.fn()} onSubmit={submit} />);
    if (!savedVideo) {
      fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
      fireEvent.click(screen.getByRole('button', { name: 'Recording or text' }));
    }
    const choose = (size = 20) => fireEvent.change(screen.getByLabelText(/Transcribe a recording/),
      { target: { files: [{ size, type: 'audio/wav', arrayBuffer: async () => new ArrayBuffer(4) }] } });
    choose(100000001);
    expect(screen.getByRole('alert')).toHaveTextContent('100 MB');
    choose();
    await screen.findByText(/Choose a recording up to 30 minutes/);
    expect(revoke).toHaveBeenCalledWith('blob:test');
    duration = 1800;
    fireEvent.change(screen.getByLabelText(/Clip start in video/), { target: { value: '16:39:55' } });
    choose();
    await screen.findByText(/Choose a clip that ends by/);
    fireEvent.change(screen.getByLabelText(/Clip start in video/), { target: { value: start } });
    choose();
    await screen.findByText(/Preparing local/);
    fireEvent.click(screen.getByText('Stop transcription'));
    expect(terminate).toHaveBeenCalledOnce();
    complete();
    expect(screen.getByLabelText('Video transcript')).toHaveValue('');
    choose();
    await screen.findByText(/Preparing local/);
    await act(async () => complete());
    expect(screen.getByRole('status')).toHaveTextContent('Machine transcript');
    if (excerpt) expect(screen.getByRole('status')).toHaveTextContent('Excerpt ' + excerpt);
    else expect(screen.getByRole('status')).not.toHaveTextContent('Excerpt');
    expect(screen.getByLabelText('Video transcript')).toHaveValue(expected);
    expect(screen.getByRole('link', { name: /Check first timestamp/ }))
      .toHaveAttribute('href', 'https://www.youtube.com/watch?v=OQ0OOzOwsJY&t=' + jump + 's');
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: savedVideo ? 'Save transcript' : 'Add Source' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', expected, true));
  } finally { vi.unstubAllGlobals(); }
});

it.each(['srt', 'vtt'])('previews local %s captions without submitting until confirmed', async ext => {
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/I8t4ZL7ZL64';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  const body = ext === 'srt' ? '1\n00:00:09,200 --> 00:00:11,000' : 'WEBVTT\n\n00:09.200 --> 00:11.000';
  fireEvent.change(screen.getByLabelText(/Import a transcript file/), { target: { files: [new File([body + '\nSample'], 'captions.' + ext)] } });
  await waitFor(() => expect(screen.getByLabelText('Video transcript')).toHaveValue('[00:09] Sample'));
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '[00:09] Sample'));
});

it('keeps the draft and requires a choice when replacement captions fail', async () => {
  const submit = vi.fn().mockResolvedValue(true);
  const url = 'https://youtu.be/I8t4ZL7ZL64';
  render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
  fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
  fireEvent.change(screen.getByLabelText('Video transcript'), { target: { value: '[00:12] My edited words' } });
  fireEvent.change(screen.getByLabelText(/Import a transcript file/), { target: { files: [new File(['bad'], 'bad.srt')] } });
  expect(screen.getByRole('button', { name: /Reading/ })).toBeDisabled();
  await screen.findByText('Keep current transcript');
  expect(screen.getByLabelText('Video transcript')).toHaveValue('[00:12] My edited words');
  expect(screen.getByRole('button', { name: 'Add Source' })).toBeDisabled();
  fireEvent.click(screen.getByText('Keep current transcript'));
  fireEvent.click(screen.getByRole('button', { name: 'Add Source' }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '[00:12] My edited words'));
});

it('requires signed-in consent for the current transcript, even on keyboard submit', async () => {
  auth.session = { access_token: 'mock' };
  try {
    const submit = vi.fn().mockResolvedValue(true);
    render(<YouTubeUrlInput open onOpenChange={vi.fn()} onSubmit={submit} />);
    const url = 'https://youtu.be/dQw4w9WgXcQ';
    fireEvent.change(screen.getByLabelText('YouTube video URL'), { target: { value: url } });
    const input = screen.getByLabelText('Video transcript');
    fireEvent.change(input, { target: { value: '0:01 Intro' } });
    const save = screen.getByRole('button', { name: 'Add Source' });
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(input).toHaveValue('0:01 Intro');
    expect(screen.getByText('1 timestamp')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest('form')!);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByText(/expand the description/i)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby', 'youtube-hint');
    const consent = screen.getByRole('checkbox', { name: /Save the link and transcript/ });
    fireEvent.click(consent);
    expect(save).toBeEnabled();
    fireEvent.change(input, { target: { value: '0:01 Edited' } });
    expect(consent).not.toBeChecked();
    expect(screen.getByText(/Confirm saving to your account again/)).toBeInTheDocument();
    fireEvent.click(consent);
    fireEvent.click(save);
    await waitFor(() => expect(submit).toHaveBeenCalledWith(url, 'en', '0:01 Edited'));
  } finally { auth.session = null; }
});
