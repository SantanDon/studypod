import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { TextItem, TextMarkedContent } from "pdfjs-dist/types/src/display/api";

function isTextItem(item: TextItem | TextMarkedContent): item is TextItem {
  return 'str' in item;
}

// Vite emits the worker as a versioned asset and supplies its final public URL.
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PDFExtractionOptions {
  maxPages?: number;
  signal?: AbortSignal;
  onScan?: (page: number, total: number) => void;
  onPage?: (text: string, needsReview: boolean, confidence?: number, words?: string[]) => void;
  useWorker?: boolean;
  disableRange?: boolean;
  disableStream?: boolean;
  verbosity?: number;
}

export interface PDFExtractionResult {
  content: string;
  chunks: string[];
  metadata: {
    extractionMethod: string;
    totalPages: number;
    extractedPages: number;
    wordCount: number;
    charCount: number;
    hasText: boolean;
  };
  success: boolean;
  error?: string;
}

function pageText(items: Array<TextItem | TextMarkedContent>): string {
  const lines: string[] = [];
  let words: string[] = [];
  for (const item of items.filter(isTextItem)) {
    if (item.str.trim()) words.push(item.str.trim());
    if (item.hasEOL) {
      lines.push(words.join(" "));
      words = [];
    }
  }
  if (words.length) lines.push(words.join(" "));
  return lines.join("\n");
}

export async function extractPDFWithFallbacks(
  file: File,
  options: PDFExtractionOptions = {}
): Promise<PDFExtractionResult> {

  const { maxPages = 1000, verbosity = 0 } = options;
  let scanner: Awaited<ReturnType<typeof import("./bookScanner").openBookScanner>> | undefined;
  try {
    // Retry opening only. A failed scan must never rerun hundreds of pages.
    const open = async (retry = false) => {
      const task = pdfjsLib.getDocument({
        cMapUrl: new URL(import.meta.env.DEV ? "/node_modules/pdfjs-dist/cmaps/" : "/assets/cmaps/", location.href).href,
        cMapPacked: true,
        data: await file.arrayBuffer(), verbosity,
        disableRange: retry || options.disableRange,
        disableStream: retry || options.disableStream,
      });
      try {
        return { task, pdf: await task.promise, retry };
      } catch (error) {
        await task.destroy();
        throw error;
      }
    };
    const { task, pdf, retry } = await open().catch(() => open(true));
    try {
      if (!Number.isInteger(maxPages) || maxPages < 1 || pdf.numPages > maxPages) {
        throw new Error(`PDF has ${pdf.numPages} pages. Split it into volumes of up to ${maxPages.toLocaleString()} pages.`);
      }
      const pages: string[] = [];
      const count = Math.min(pdf.numPages, maxPages);
      for (let number = 1; number <= count; number++) {
        options.signal?.throwIfAborted();
        const page = await pdf.getPage(number);
        try {
          let text = pageText((await page.getTextContent()).items);
          let confidence: number | undefined;
          let needsReview = false;
          let words: string[] = [];
          options.onScan?.(number, count);
          if (!text.trim() || text.includes("\uFFFD") || text.includes("\u0000")) {
            const { openBookScanner } = await import("./bookScanner");
            // Retry only the failed page. Never silently omit a page from a book.
            for (let attempt = 0; attempt < 2; attempt++) {
              options.signal?.throwIfAborted();
              scanner ??= await openBookScanner();
              try {
                text = await scanner.read(page, (score, review, uncertain = []) => {
                  words = uncertain;
                  confidence = score;
                  needsReview = review;
                }, options.signal);
                break;
              } catch {
                options.signal?.throwIfAborted();
                if (attempt) throw new Error(`Could not scan page ${number}. Check the PDF and try again.`);
                await scanner.close();
                scanner = undefined;
              }
            }
            options.signal?.throwIfAborted();
          }
          options.onPage?.(text, !text.trim() || needsReview, confidence, words);
          if (text.trim()) pages.push(text);
        } finally {
          page.cleanup?.();
        }
      }
      const content = pages.join("\n\n");
      if (!content) throw new Error("No readable text found in this PDF.");
      return {
        content, chunks: chunkText(content),
        metadata: {
          extractionMethod: scanner ? "pdfjs-local-ocr" : retry ? "pdfjs-retry" : "pdfjs-worker",
          totalPages: pdf.numPages, extractedPages: pages.length,
          wordCount: content.split(/\s+/).filter(Boolean).length,
          charCount: content.length, hasText: true,
        },
        success: true,
      };
    } finally {
      try { await scanner?.close(); } finally { await task.destroy(); }
    }
  } catch (error) {
    return createEmptyResult("pdfjs", error);
  }
}

/**
 * Create empty result for failed extraction
 */
function createEmptyResult(
  method: string,
  error: unknown
): PDFExtractionResult {
  return {
    content: "",
    chunks: [],
    metadata: {
      extractionMethod: method,
      totalPages: 0,
      extractedPages: 0,
      wordCount: 0,
      charCount: 0,
      hasText: false
    },
    success: false,
    error: error instanceof Error ? error.message : String(error)
  };
}

/**
 * Helper function to chunk text
 */
function chunkText(text: string, maxChunkSize: number = 1000): string[] {
  if (text.length <= maxChunkSize) {
    return [text];
  }

  // Split by paragraphs first
  const paragraphs = text.split(/\n\s*\n/).filter(p => p.trim().length > 0);
  const chunks: string[] = [];
  let currentChunk = "";

  for (const paragraph of paragraphs) {
    if (currentChunk.length + paragraph.length > maxChunkSize && currentChunk.length > 0) {
      chunks.push(currentChunk.trim());
      currentChunk = paragraph + "\n\n";
    } else {
      currentChunk += paragraph + "\n\n";
    }
  }

  if (currentChunk.trim().length > 0) {
    chunks.push(currentChunk.trim());
  }

  return chunks.length > 0 ? chunks : [text];
}

/**
 * Enhanced PDF extraction with improved error handling and fallbacks
 */
export async function enhancedPDFExtraction(file: File, options?: PDFExtractionOptions): Promise<PDFExtractionResult> {
  return extractPDFWithFallbacks(file, options);
}

export default {
  extractPDFWithFallbacks,
  enhancedPDFExtraction
};
