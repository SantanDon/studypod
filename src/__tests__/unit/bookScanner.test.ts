import { expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import { openBookScanner, uncertainWords } from "@/lib/extraction/bookScanner";

vi.mock("tesseract.js/dist/worker.min.js?url", () => ({ default: "/worker.js" }));
vi.mock("tesseract.js-core/tesseract-core-lstm.wasm.js?url", () => ({ default: "/core.js" }));
vi.mock("tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url", () => ({ default: "/simd.js" }));
vi.mock("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url", () => ({ default: "/eng.gz" }));
const recognize = vi.hoisted(() => vi.fn());
vi.mock("tesseract.js", () => ({
  OEM: { LSTM_ONLY: 1 },
  createWorker: async () => ({ recognize, terminate: vi.fn() }),
}));

it.each([
  [93, "original page", 93, false],
  [81, "improved page", 97, true],
  [81, "title", 99, true],
  [81, "worse reading", 70, true],
] as const)("reviews uncertain scans and protects coverage (%s, %s)", async (score, retry, confidence, review) => {
  const widths: number[] = [];
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: scale, height: scale }),
    render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
      widths.push(canvas.width);
      return { promise: Promise.resolve() };
    },
  } as unknown as PDFPageProxy;
  recognize.mockReset().mockResolvedValueOnce({ data: { text: "original page", confidence: score } })
    .mockResolvedValueOnce({ data: { text: retry, confidence } });
  const scanner = await openBookScanner();
  const report = vi.fn();
  const accepted = retry === "improved page";
  expect(await scanner.read(page, report)).toBe(accepted ? retry : "original page");
  expect(widths).toEqual(review ? [1450, 2150] : [1450]);
  expect(report).toHaveBeenCalledWith(accepted ? confidence : score, review, []);
  await scanner.close();
});

it("surfaces uncertain words once without proposing corrections", () => {
  const row = (score: number, word: string) => '5\t1\t1\t1\t1\t1\t0\t0\t1\t1\t'+score+'\t'+word;
  expect(uncertainWords([row(16, "Twn"), row(40, "Twn"), row(55, "Town"),
    row(0, "."), row(10, "Émile"), "bad"].join("\n"))).toEqual(["Twn", "Émile"]);
  expect(uncertainWords(null)).toEqual([]);
});
