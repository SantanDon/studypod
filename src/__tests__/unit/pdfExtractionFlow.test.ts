import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pdfjs = vi.hoisted(() => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: "" },
}));

vi.mock("pdfjs-dist", () => pdfjs);
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/pdf.worker.min.mjs",
}));

const scanner = vi.hoisted(() => ({ read: vi.fn(), close: vi.fn() }));
vi.mock("@/lib/extraction/bookScanner", () => ({ openBookScanner: async () => scanner }));
const { enhancedPDFExtraction } = await import("@/lib/extraction/pdfExtractor");

describe("enhancedPDFExtraction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns extracted text and metadata for a readable PDF", async () => {
    pdfjs.getDocument.mockReturnValue({
      destroy: vi.fn(),
      promise: Promise.resolve({
        numPages: 1,
        getPage: vi.fn().mockResolvedValue({
          getTextContent: vi.fn().mockResolvedValue({
            items: [{ str: "StudyPod extracts real PDF text" }],
          }),
        }),
      }),
    });

    const file = new File([new Uint8Array([1, 2, 3])], "readable.pdf", {
      type: "application/pdf",
    });
    const result = await enhancedPDFExtraction(file);

    expect(result).toMatchObject({
      success: true,
      content: "StudyPod extracts real PDF text",
      metadata: {
        extractionMethod: "pdfjs-worker",
        totalPages: 1,
        extractedPages: 1,
        hasText: true,
      },
    });
    expect(result.chunks).toEqual(["StudyPod extracts real PDF text"]);
  });

  it("reopens transferred bytes after failure and preserves PDF line breaks for citations", async () => {
    const destroyFailed = vi.fn();
    const destroyRead = vi.fn();
    pdfjs.getDocument
      .mockImplementationOnce(({ data }: { data: ArrayBuffer }) => {
        structuredClone(data, { transfer: [data] });
        return { promise: Promise.reject(new Error("Worker load failed")), destroy: destroyFailed };
      })
      .mockImplementationOnce(({ data }: { data: ArrayBuffer }) => {
        expect(Array.from(new Uint8Array(data))).toEqual([1, 2, 3]);
        expect(destroyFailed).toHaveBeenCalledOnce();
        return {
          destroy: destroyRead,
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getTextContent: async () => ({ items: [
                { str: "Rain" }, { str: "gauge", hasEOL: true },
                { type: "beginMarkedContent" }, { str: "", hasEOL: true },
                { str: "Read the scale.", hasEOL: true },
              ] }),
            }),
          }),
        };
      });

    const file = new File([new Uint8Array([1, 2, 3])], "lines.pdf");
    const result = await enhancedPDFExtraction(file);
    expect(result.content).toBe("Rain gauge\n\nRead the scale.");
    expect(result.chunks).toEqual([result.content]);
    expect(result.metadata.extractionMethod).toBe("pdfjs-retry");
    expect(destroyRead).toHaveBeenCalledOnce();
  });

  it("reads mixed books past page 50 and recognizes only image pages", async () => {
    const onScan = vi.fn();
    scanner.read.mockResolvedValueOnce("Scanned opening").mockResolvedValueOnce("Scanned ending");
    pdfjs.getDocument.mockReturnValue({
      destroy: vi.fn(),
      promise: Promise.resolve({
        numPages: 251,
        getPage: async (n: number) => ({
          getTextContent: async () => ({ items: n === 1 || n === 251 ? [] : [{str: "Page " + n}] }),
        }),
      }),
    });
    const result = await enhancedPDFExtraction(new File(["scan"], "book.pdf"), { onScan });
    expect(result.metadata).toMatchObject({ extractedPages: 251, extractionMethod: "pdfjs-local-ocr" });
    expect(result.content).toMatch(/^Scanned opening[\s\S]*Page 250\n\nScanned ending$/);
    expect(onScan).toHaveBeenCalledTimes(251);
    expect(onScan).toHaveBeenLastCalledWith(251, 251);
    expect(scanner.close).toHaveBeenCalledOnce();
  });

  it("retries only a failed page and never silently drops it", async () => {
    const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items: [] }) }));
    const destroy = vi.fn();
    pdfjs.getDocument.mockReturnValue({ destroy, promise: Promise.resolve({ numPages: 3, getPage }) });
    scanner.read.mockResolvedValueOnce("Opening").mockRejectedValueOnce("failed").mockRejectedValueOnce("failed");
    const result = await enhancedPDFExtraction(new File(["scan"], "book.pdf"));
    expect(result.success).toBe(false);
    expect(result.error).toContain("page 2");
    expect(getPage).toHaveBeenCalledTimes(2);
    expect(scanner.close).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("releases the worker when a reader stops a scan", async () => {
    const controller = new AbortController();
    const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items: [] }) }));
    pdfjs.getDocument.mockReturnValue({ destroy: vi.fn(), promise: Promise.resolve({ numPages: 251, getPage }) });
    scanner.read.mockImplementationOnce(async () => { controller.abort(); return "Opening"; });
    const result = await enhancedPDFExtraction(new File(["scan"], "book.pdf"), { signal: controller.signal });
    expect(result.success).toBe(false);
    expect(getPage).toHaveBeenCalledOnce();
    expect(scanner.close).toHaveBeenCalledOnce();
  });

  it("returns a structured failure instead of a false success for an invalid PDF", async () => {
    pdfjs.getDocument.mockReturnValue({
      destroy: vi.fn(),
      promise: {
        then: (_resolve: unknown, reject: (error: Error) => void) =>
          reject(new Error("Invalid PDF structure")),
      },
    });

    const file = new File([new Uint8Array()], "invalid.pdf", {
      type: "application/pdf",
    });
    const result = await enhancedPDFExtraction(file);

    expect(result).toMatchObject({
      success: false,
      content: "",
      chunks: [],
      metadata: {
        totalPages: 0,
        extractedPages: 0,
        hasText: false,
      },
      error: "Invalid PDF structure",
    });
  });

  it("flags low confidence and blank pages and rescans broken character mappings", async () => {
    const onPage = vi.fn();
    scanner.read.mockImplementationOnce(async (_, report) => { report(62, true, ["Check"]); return "Check this"; })
      .mockImplementationOnce(async (_, report) => { report(0, true); return ""; });
    pdfjs.getDocument.mockReturnValue({
      destroy: vi.fn(),
      promise: Promise.resolve({ numPages: 2, getPage: async (n: number) => ({
        getTextContent: async () => ({ items: n === 1 ? [{ str: "broken\uFFFD" }] : [] }),
      }) }),
    });
    const result = await enhancedPDFExtraction(new File(["scan"], "scan.pdf"), { onPage });
    expect(result.success).toBe(true);
    expect(onPage.mock.calls).toEqual([["Check this", true, 62, ["Check"]], ["", true, 0, []]]);
  });

  it("refuses to return a truncated book as a successful import", async () => {
    pdfjs.getDocument.mockReturnValue({ destroy: vi.fn(), promise: Promise.resolve({ numPages: 251 }) });
    const result = await enhancedPDFExtraction(new File(["scan"], "scan.pdf"), { maxPages: 50 });
    expect(result.success).toBe(false);
    expect(result.error).toContain("251 pages");
  });
});
