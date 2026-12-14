import { createWorker, OEM } from "tesseract.js";
import workerPath from "tesseract.js/dist/worker.min.js?url";
import corePath from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import simdCore from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url";
import english from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import type { PDFPageProxy } from "pdfjs-dist";

// Only surface uncertain readings. Never autocorrect names or quotations.
export function uncertainWords(tsv?: string | null) {
  const words = new Set<string>();
  for (const row of tsv?.split(/\r?\n/) ?? []) {
    const fields = row.split("\t");
    const score = Number(fields[10]);
    const word = fields[11]?.trim();
    if (fields[0] === "5" && fields[10] && score >= 0 && score < 55 && word && /\p{L}/u.test(word)) {
      words.add(word);
    }
  }
  return [...words];
}

export async function openBookScanner() {
  // Tesseract reports language initialization failures only via errorHandler.
  let failStartup!: (reason: Error) => void;
  const failed = new Promise<never>((_, reject) => { failStartup = reject; });
  const startup = createWorker("eng", OEM.LSTM_ONLY, {
    errorHandler: () => failStartup(new Error("Could not load the English scanner. Reload and try again.")),
    langPath: new URL(".", new URL(english, location.href)).href,
    workerPath, corePath: WebAssembly.validate(new Uint8Array([
      0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11,
    ])) ? simdCore : corePath, workerBlobURL: false, cacheMethod: "none",
  });
  const timer = setTimeout(() => {
    failStartup(new Error("Scanner startup timed out. Reload and try again."));
    void startup.then(lateWorker => lateWorker.terminate(), () => {});
  }, 60000);
  const worker = await Promise.race([startup, failed]).finally(() => clearTimeout(timer));
  async function recognize(page: PDFPageProxy, size: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: size / Math.max(base.width, base.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    try {
      await page.render({ canvas, viewport }).promise;
      signal?.throwIfAborted();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let cancel: (() => void) | undefined;
      const stop = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Page timed out")), 60000);
        cancel = () => reject(signal?.reason);
        signal?.addEventListener("abort", cancel, { once: true });
      });
      const { data } = await Promise.race([worker.recognize(canvas, {}, { text: true, tsv: true }), stop]).finally(() => {
        clearTimeout(timeout);
        if (cancel) signal?.removeEventListener("abort", cancel);
      });
      const text = data.text.trim().replace(/([a-z])-\r?\n(?=[a-z])/g, "$1");
      return { text, confidence: data.confidence, words: uncertainWords(data.tsv).filter(word => text.includes(word)) };
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  return {
    async read(page: PDFPageProxy, report?: (confidence: number, needsReview: boolean, words: string[]) => void, signal?: AbortSignal) {
      let best = await recognize(page, 1450, signal);
      const needsReview = !best.text || best.confidence < 85;
      if (needsReview) {
        const retry = await recognize(page, 2150, signal);
        // Avoid replacing a whole page with a confident reading of just its heading.
        if (retry.text && retry.text.length >= best.text.length * 0.9 &&
            (!best.text || retry.confidence > best.confidence)) {
          best = retry;
        }
      }
      report?.(best.confidence, needsReview || best.words.length > 0, best.words);
      return best.text;
    },
    close: () => worker.terminate(),
  };
}
