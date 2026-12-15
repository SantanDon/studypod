/**
 * Audio Extraction Utilities using Transformers.js (Whisper)
 * Runs entirely client-side.
 */

import { pipeline, env } from '@huggingface/transformers';

import { verifiedWhisperFetch, whisperRevisions } from './whisperIntegrity';

// Configuration for browser environment
env.allowLocalModels = false;
env.useBrowserCache = true;
env.fetch = verifiedWhisperFetch(env.fetch);
const wasm = env.backends?.onnx?.wasm;
if (wasm && import.meta.env.PROD) {
  wasm.numThreads = 1;
  wasm.wasmPaths = new URL('/assets/speech/', self.location.origin).href;
}

// Singleton to manage the model pipeline
class SpeechRecognitionPipeline {
  static task = 'automatic-speech-recognition';
  // Default to Base for transcript fidelity; Tiny remains an explicit comparison opt-in.
  static readonly model = import.meta.env.VITE_AUDIO_TRANSCRIPTION_MODEL === 'onnx-community/whisper-tiny'
    ? 'onnx-community/whisper-tiny'
    : 'onnx-community/whisper-base';
  static instance: unknown = null;
  static loading: Promise<unknown> | null = null;

  static async getInstance(progress_callback?: (data: { status: string; progress?: number }) => void) {
    if (this.instance === null) {
      console.log(`Loading Whisper model: ${this.model}...`);
      if (!this.loading) {
        this.loading = pipeline(this.task as "automatic-speech-recognition", this.model, {
          revision: whisperRevisions[this.model],
          dtype: 'q8',
          progress_callback
        }).then(instance => {
          this.instance = instance;
          return instance;
        }).finally(() => { this.loading = null; });
      }
      await this.loading;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.instance as any; // Cast back to any for legacy usage if necessary, but internal type is safe
  }
}

export interface AudioExtractionResult {
  text: string;
  captionText?: string;
  language?: string;
  metadata: {
     duration?: number;
     model: string;
  }
}

/**
 * Extract text from an audio or video file using local Whisper model.
 */
export async function extractAudio(
    file: File | Float32Array, 
    onStatusUpdate?: (status: string) => void
): Promise<AudioExtractionResult> {
  
  const startTime = performance.now();
  let url: string | undefined;
  
  try {
    if (!(file instanceof Float32Array) && typeof AudioContext === 'undefined') {
      throw new Error('Audio transcription is unavailable in this browser. Use a browser with Web Audio support or upload a text transcript instead.');
    }
    if (!(file instanceof Float32Array) && file.size === 0) {
      throw new Error('The audio file is empty. Upload a recording containing speech or a text transcript instead.');
    }
    if (onStatusUpdate) onStatusUpdate("Loading Whisper model...");
    
    // 1. Get the transcriber pipeline
    const transcriber = await SpeechRecognitionPipeline.getInstance((data: { status: string; progress?: number }) => {
        if (data.status === 'progress' && onStatusUpdate) {
            // Report download progress
            const percent = data.progress ? Math.round(data.progress) : 0;
            if (percent % 10 === 0) { // Throttle updates
                 onStatusUpdate(`Downloading model: ${percent}%`);
            }
        }
    });

    if (onStatusUpdate) onStatusUpdate("Transcribing audio (this may take a moment)...");

    // 2. Prepare input
    if (!(file instanceof Float32Array)) url = URL.createObjectURL(file);

    // 3. Run transcription
    // Using chunk_length_s to handle longer files better
    const output = await transcriber(url ?? file, {
      chunk_length_s: 30,
      stride_length_s: 5,
      task: 'transcribe',
      return_timestamps: true
    });

    const text = typeof output === 'string' ? output : 
                 (output?.text || (Array.isArray(output) ? output.map(c => c.text || '').join(' ') : ''));
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('No speech transcript was produced. Try a clear recording in a supported audio format, or upload a text transcript instead.');
    }

    const endTime = performance.now();
    const duration = (endTime - startTime) / 1000;
    
    console.log(`Audio transcription completed in ${duration.toFixed(2)}s`);

    return {
        text: text.trim(),
        captionText: formatSpeechCaptions(output?.chunks, text.trim()),
        metadata: {
            duration,
            model: SpeechRecognitionPipeline.model
        }
    };

  } catch (error) {
    console.error("Audio extraction failed:", error);
    throw new Error(`Audio extraction failed: ${error instanceof Error ? error.message : String(error)} Check that the browser can download the Whisper model and decode this recording, or upload a text transcript instead.`);
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

export function formatSpeechCaptions(chunks: unknown, fallback: string) {
  if (!Array.isArray(chunks) || !chunks.length) return fallback;
  const lines: string[] = [];
  let previous = -1;
  for (const chunk of chunks) {
    const start = chunk?.timestamp?.[0];
    if (typeof start !== 'number' || !Number.isFinite(start) || start < previous ||
        start >= 60_000 || typeof chunk?.text !== 'string') return fallback;
    previous = start;
    const seconds = Math.floor(start);
    const words = chunk.text.trim().replace(/\s+/g, ' ');
    if (words) lines.push('[' + Math.floor(seconds / 60) + ':' +
      String(seconds % 60).padStart(2, '0') + '] ' + words);
  }
  return lines.join('\n') || fallback;
}
