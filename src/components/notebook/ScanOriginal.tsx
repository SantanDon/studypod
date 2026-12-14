import { useEffect, useRef, useState } from "react";

export function ScanOriginal({ file, page }: { file: File; page: number }) {
  const [zoom, setZoom] = useState(false);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const target = canvas.current;
    if (!open || !target) return;
    let active = true;
    let dispose: (() => void) | undefined;
    setStatus("Opening original page…");
    async function draw(surface: HTMLCanvasElement) {
      const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
        import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      ]);
      if (!active) return;
      GlobalWorkerOptions.workerSrc = worker.default;
      const data = await file.arrayBuffer();
      if (!active) return;
      const task = getDocument({ data });
      dispose = () => { void task.destroy().catch((): void => {}); };
      const pdf = await task.promise;
      if (!active) return;
      const original = await pdf.getPage(page);
      if (!active) return;
      const base = original.getViewport({ scale: 1 });
      const viewport = original.getViewport({ scale: Math.min(1440 / base.width, 2200 / base.height) });
      surface.width = Math.ceil(viewport.width);
      surface.height = Math.ceil(viewport.height);
      await original.render({ canvas: surface, viewport }).promise;
      if (active) setStatus("");
    }
    void draw(target).catch(() => {
      if (active) setStatus("Preview unavailable. Check this page in your PDF.");
    }).finally(() => { dispose?.(); dispose = undefined; });
    return () => { active = false; dispose?.(); dispose = undefined; };
  }, [file, page, open]);

  return (
    <details className="min-w-0 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2 font-medium">Compare with original · Page {page}</summary>
      {open && (
        <>
        <button type="button" className="min-h-11 px-2 font-medium underline" onClick={() => setZoom(value => !value)}>
          {zoom ? "Fit page to width" : "Enlarge page"}
        </button>
        <div key={page} className="max-h-[32dvh] overflow-auto rounded-md border" tabIndex={0} role="region" aria-label="Original PDF page">
          <span role="status">{status}</span>
          <canvas key={page} ref={canvas} aria-label={`Page ${page}`} className={zoom ? "block w-[52rem] max-w-none" : "block w-full"} />
        </div>
        </>
      )}
    </details>
  );
}
