export const whisperRevisions = {
  'onnx-community/whisper-base': '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
  'onnx-community/whisper-tiny': 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7',
} as const;

// Hub LFS SHA-256 and exact byte counts for the q8 browser weights at these revisions.
const weights = new Map<string, [number, string]>();
for (const [id, revision] of Object.entries(whisperRevisions)) {
  const base = id.endsWith('-base');
  const prefix = 'https://huggingface.co/' + id + '/resolve/' + revision + '/onnx/';
  weights.set(prefix + 'encoder_model_quantized.onnx', base
    ? [23201314, '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46']
    : [10124990, '2af4a414ca47aa30f61246017e5fe82b0a8d229281d1255ba666a2a7f6b84d19']);
  weights.set(prefix + 'decoder_model_merged_quantized.onnx', base
    ? [53693315, 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b']
    : [30719241, '25e807a962b6349356d0ea5d0dfe530b7e5bf0e2a484aeca0359d03143faddd3']);
}

// Validate before Transformers.js can cache or execute a newly downloaded weight.
export function verifiedWhisperFetch(download: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const match = url.match(/^https:\/\/huggingface\.co\/(onnx-community\/whisper-(?:base|tiny))\/resolve\/([^/]+)\/(.+)$/);
    if (!match) return download(input, init);
    const [, model, revision, file] = match;
    const expected = whisperRevisions[model as keyof typeof whisperRevisions];
    // Transformers probes main for progress totals even on cached, pinned loads.
    if (init?.cache === 'no-store' && new Headers(init.headers).get('Range') === 'bytes=0-0') {
      const size = weights.get(url.replace('/resolve/' + revision + '/', '/resolve/' + expected + '/'))?.[0];
      return new Response(null, { headers: size ? { 'Content-Length': String(size) } : {} });
    }
    // Pipeline file discovery also reads config before forwarding the requested revision.
    if (revision === 'main' && file === 'config.json') {
      return download(url.replace('/resolve/main/', '/resolve/' + expected + '/'), init);
    }
    if (revision !== expected) throw new Error('Unrecognized speech model revision.');
    if (!file.startsWith('onnx/')) return download(input, init);
    const pin = weights.get(url);
    if (!pin) throw new Error('Unrecognized speech model file.');
    const response = await download(input, init);
    if (!response.ok) return response;
    return checkWeight(response, ...pin);
  };
}

export async function checkWeight(response: Response, size: number, sha256: string) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing speech model data.');
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw new Error('Speech model exceeds expected size.');
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== size) throw new Error('Incomplete speech model.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== sha256) {
    throw new Error('Speech model integrity check failed.');
  }
  return new Response(bytes, { headers: { 'Content-Length': String(size), 'Content-Type': 'application/octet-stream' } });
}
