import { createWorker, OEM } from "tesseract.js";
import workerPath from "tesseract.js/dist/worker.min.js?url";
import corePath from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import simdCore from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url";
import english from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import type { PDFPageProxy } from "pdfjs-dist";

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
  return {
    async read(page: PDFPageProxy, report?: (confidence: number) => void, signal?: AbortSignal) {
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1450 / Math.max(base.width, base.height) });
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
        const { data } = await Promise.race([worker.recognize(canvas), stop]).finally(() => {
          clearTimeout(timeout);
          if (cancel) signal?.removeEventListener("abort", cancel);
        });
        report?.(data.confidence);
        return data.text.trim().replace(/([a-z])-\r?\n(?=[a-z])/g, "$1");
      } finally {
        canvas.width = canvas.height = 0;
      }
    },
    close: () => worker.terminate(),
  };
}
