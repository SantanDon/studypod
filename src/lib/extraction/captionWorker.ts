import { extractAudio } from './audioExtractor';

self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
  try {
    const result = await extractAudio(data, status => self.postMessage({ status }));
    self.postMessage({ words: result.captionText || result.text });
  } catch {
    self.postMessage({ error: true });
  }
};
