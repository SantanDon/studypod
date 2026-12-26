/** Use Vite's bundled ONNX runtime in both the page and the synthesis worker. */
export async function loadKokoro() {
  const { KokoroTTS, env } = await import('kokoro-js');
  // Clear the library's CDN prefix. ONNX resolves its own versioned WASM asset.
  env.wasmPaths = {};
  return KokoroTTS;
}
