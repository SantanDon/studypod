import { afterEach, expect, it, vi } from 'vitest';
import { prepareRecordingAudio } from '@/lib/extraction/recordingAudio';

afterEach(() => { vi.unstubAllGlobals(); });

function recording(metadata: number | null = 1) {
  const controller = new AbortController();
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:recording';
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal('Audio', class {
    duration = metadata;
    onloadedmetadata?: () => void;
    set src(value: string) { if (value && metadata !== null) this.onloadedmetadata?.(); }
    removeAttribute() {}
  });
  const arrayBuffer = vi.fn(async () => new ArrayBuffer(8));
  const file = { arrayBuffer } as unknown as File;
  const audio = { sampleRate: 16000, length: 16000, numberOfChannels: 2, getChannelData: vi.fn() };
  const mix = new Float32Array([0.25, -0.75]);
  const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), buffer: null };
  const contexts = vi.fn();
  const decode = vi.fn(async () => audio);
  const render = vi.fn(async () => ({ getChannelData: () => mix }));
  vi.stubGlobal('OfflineAudioContext', class {
    constructor(...params: number[]) { contexts(...params); }
    decodeAudioData = decode;
    createBufferSource = () => source;
    startRendering = render;
  });
  return {
    prepare: (start = 0) => prepareRecordingAudio(file, start, controller.signal),
    abort: () => controller.abort(), revoke, arrayBuffer, audio, source, decode, render, mix, contexts,
  };
}

it('decodes at 16 kHz and renders stereo into a single native channel without reading input channels on the UI', async () => {
  const job = recording(10);
  const result = await job.prepare();
  expect(job.contexts.mock.calls).toEqual([[1, 1, 16000], [1, 16000, 16000]]);
  expect(job.source.buffer).toBe(job.audio);
  expect(job.source.start).toHaveBeenCalledOnce();
  expect(job.source.disconnect).toHaveBeenCalledOnce();
  expect(job.audio.getChannelData).not.toHaveBeenCalled();
  expect(result.duration).toBe(1);
  expect(result.samples).toBe(job.mix);
});

it('passes mono through without an extra render or sample copy', async () => {
  const job = recording();
  job.audio.numberOfChannels = 1;
  job.audio.getChannelData.mockReturnValue(job.mix);
  expect((await job.prepare()).samples).toBe(job.mix);
  expect(job.render).not.toHaveBeenCalled();
});

it.each([0, NaN, Infinity, 1800.01])('rejects duration %s before reading the file', async duration => {
  const job = recording(duration);
  await expect(job.prepare()).rejects.toThrow(/recording/);
  expect(job.arrayBuffer).not.toHaveBeenCalled();
  expect(job.revoke).toHaveBeenCalledOnce();
});

it.each([
  { audio: { length: 1800 * 16000 + 1 }, start: 0, error: /30 minutes/ },
  { audio: { length: 16001 }, start: 59999, error: /ends by/ },
  { audio: { sampleRate: 96000 }, start: 0, error: /mono WAV/ },
  { audio: { length: 1800 * 16000, numberOfChannels: 6 }, start: 0, error: /mono WAV/ },
])('checks actual decoded boundaries before allocating the mix $audio', async ({ audio, start, error }) => {
  const job = recording();
  Object.assign(job.audio, audio);
  await expect(job.prepare(start)).rejects.toThrow(error);
  expect(job.render).not.toHaveBeenCalled();
});

it('revokes a pending metadata URL immediately when stopped', async () => {
  const job = recording(null);
  const pending = job.prepare();
  job.abort();
  expect(job.revoke).toHaveBeenCalledOnce();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(job.arrayBuffer).not.toHaveBeenCalled();
});

it('ignores decoded samples if stopped during native decode', async () => {
  const job = recording();
  job.decode.mockImplementation(async () => { job.abort(); return job.audio; });
  await expect(job.prepare()).rejects.toMatchObject({ name: 'AbortError' });
  expect(job.render).not.toHaveBeenCalled();
});

it('stops the render source on cancellation and discards its result', async () => {
  const job = recording();
  job.render.mockImplementation(async () => { job.abort(); return { getChannelData: () => job.mix }; });
  await expect(job.prepare()).rejects.toMatchObject({ name: 'AbortError' });
  expect(job.source.stop).toHaveBeenCalledOnce();
  expect(job.source.disconnect).toHaveBeenCalledOnce();
});

it('offers transcript recovery on native rendering errors', async () => {
  const job = recording();
  job.render.mockRejectedValue(new Error('internal error'));
  await expect(job.prepare()).rejects.toThrow(/paste the transcript/);
  expect(job.source.disconnect).toHaveBeenCalledOnce();
});
