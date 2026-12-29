import { clipEndLimit } from './recordingClip';

const speechRate = 16_000;
const maxSeconds = 30 * 60;
const maxDecodedSamples = 2 * speechRate * maxSeconds;

export class RecordingAudioError extends Error {}

function checkDuration(duration: number, start: number) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RecordingAudioError('Could not read the recording length. Try a WAV file or paste the transcript.');
  }
  if (duration > maxSeconds) {
    throw new RecordingAudioError('Choose a recording up to 30 minutes or import a transcript for longer videos.');
  }
  if (start + duration > clipEndLimit) {
    throw new RecordingAudioError('Choose a clip that ends by 16:40:00.');
  }
}

// Screen long compressed recordings before asking the browser to allocate PCM.
function recordingDuration(file: File, signal: AbortSignal): Promise<number> {
  return new Promise(resolve => {
    const media = new Audio();
    const url = URL.createObjectURL(file);
    const finish = (duration = 0) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      media.onloadedmetadata = media.onerror = null;
      media.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const cancel = () => finish();
    const timer = setTimeout(cancel, 10_000);
    signal.addEventListener('abort', cancel, { once: true });
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = cancel;
    media.preload = 'metadata';
    media.src = url;
  });
}

async function downmix(audio: AudioBuffer, signal: AbortSignal) {
  // Transfer the decoded mono channel directly. For multiple channels, let
  // Web Audio do the speaker mix asynchronously instead of looping on the UI.
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const context = new OfflineAudioContext(1, audio.length, speechRate);
  const source = context.createBufferSource();
  source.buffer = audio;
  source.connect(context.destination);
  source.start();
  const stop = () => source.stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const mono = await context.startRendering();
    signal.throwIfAborted();
    return mono.getChannelData(0);
  } finally {
    signal.removeEventListener('abort', stop);
    source.disconnect();
  }
}

export async function prepareRecordingAudio(file: File, start: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const duration = await recordingDuration(file, signal);
  signal.throwIfAborted();
  checkDuration(duration, start);
  try {
    // decodeAudioData resamples to the context's target rate, including for
    // high-rate input. It cannot be interrupted once the browser starts it.
    const decoder = new OfflineAudioContext(1, 1, speechRate);
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const audio = await decoder.decodeAudioData(bytes);
    signal.throwIfAborted();
    const decodedSeconds = audio.length / speechRate;
    checkDuration(decodedSeconds, start);
    if (audio.sampleRate !== speechRate || audio.length * audio.numberOfChannels > maxDecodedSamples) {
      throw new RecordingAudioError('Choose a shorter recording, a mono WAV file or paste the transcript.');
    }
    const samples = await downmix(audio, signal);
    signal.throwIfAborted();
    return { samples, duration: decodedSeconds };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RecordingAudioError) throw error;
    throw new RecordingAudioError('Could not read this recording on this device. Try a shorter mono WAV file or paste the transcript.');
  }
}
