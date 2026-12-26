import { concatenatePcmWav, type WavPart } from "./pcmWav";
import { getStreamingTTSGenerator } from "./streamingTTSGenerator";
import { getTTSWorkerManager, TTSWorkerManager, type ProgressCallback } from "./ttsWorker";

export const MAX_CHAPTER_CHARS = 6000;
const MAX_CHUNK_CHARS = 280;
// Bound the PCM retained before assembly even for unusually slow passages.
const MAX_AUDIO_BYTES = 48 * 1024 * 1024;
let generating = false;

function splitChapter(text: string): string[] {
  let remaining = text.trim();
  if (!remaining) throw new Error("Enter chapter text to generate audio.");
  if (remaining.length > MAX_CHAPTER_CHARS) {
    throw new Error("Choose a shorter chapter of up to " + MAX_CHAPTER_CHARS + " characters.");
  }

  const chunks: string[] = [];
  remaining = remaining.replace(/\s+/gu, " ");
  while (remaining.length > MAX_CHUNK_CHARS) {
    // Prefer a complete sentence, including its closing quotation marks.
    const preview = remaining.slice(0, MAX_CHUNK_CHARS + 1);
    let end = 0;
    for (const match of preview.matchAll(/[.!?…]["'”’)\]]*(?= )/gu)) {
      end = match.index + match[0].length;
    }
    if (!end) end = preview.lastIndexOf(" ");
    if (end < 1) throw new Error("This chapter contains a word too long to read aloud.");
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end + 1);
  }
  chunks.push(remaining);
  return chunks;
}

export async function generateBrowserChapter(
  text: string,
  { signal, onProgress, onVoiceProgress }: {
    signal: AbortSignal;
    onProgress: (completed: number, total: number) => void;
    onVoiceProgress?: ProgressCallback;
  },
): Promise<Blob> {
  signal.throwIfAborted();
  const chunks = splitChapter(text);
  const podcast = getStreamingTTSGenerator();
  if (generating || podcast.isRunning()) {
    throw new Error("Finish or cancel the current audio generation first.");
  }
  if (!TTSWorkerManager.isSupported() || typeof WebAssembly === "undefined") {
    throw new Error("This browser cannot generate downloadable chapter audio.");
  }

  // Share the guided reading model. Its worker validates complete token sequences.
  const worker = getTTSWorkerManager();
  const cancel = () => {
    // Termination also interrupts the initial model download.
    if (!podcast.isRunning()) worker.terminate();
  };
  generating = true;
  try {
    onProgress(0, chunks.length);
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    await worker.initialize(onVoiceProgress);
    const parts: WavPart[] = [];
    let bytes = 0;
    for (const chunk of chunks) {
      signal.throwIfAborted();
      if (podcast.isRunning()) throw new Error("Wait for the podcast to finish before trying again.");
      const { audioBlob, audioUrl } = await worker.synthesize(chunk, "af_heart", 1);
      URL.revokeObjectURL(audioUrl);
      signal.throwIfAborted();
      bytes += audioBlob.size;
      if (bytes > MAX_AUDIO_BYTES) throw new Error("This recording is too long. Choose a shorter chapter.");
      const buffer = await audioBlob.arrayBuffer();
      signal.throwIfAborted();
      parts.push({ buffer, pauseAfterMs: 140 });
      onProgress(parts.length, chunks.length);
    }
    signal.throwIfAborted();
    return new Blob([concatenatePcmWav(parts)], { type: "audio/wav" });
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    generating = false;
  }
}
