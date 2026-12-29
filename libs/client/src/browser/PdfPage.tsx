import { useEffect, useState, useRef } from "react";
import { getDocument, PDFWorker, type PDFDocumentProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { browser } from "./client";

// Parse in the worker, paint one bounded canvas. Never mount document HTML,
// links, forms, attachments or the scripting manager.
export default function PdfPage({ id, document }: { id: string; document: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    const port = new PdfWorker();
    const worker = PDFWorker.create({ port });
    let task: ReturnType<typeof getDocument> | undefined;
    void browser
      .request({ type: "readPdf", id, document })
      .then(async (encoded) => {
        if (!active) return;
        if (!encoded) throw Error();
        const data = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
        task = getDocument({
          worker,
          data,
          enableXfa: false,
          useWorkerFetch: false,
          isOffscreenCanvasSupported: false,
          maxImageSize: 16000000,
          useWasm: false,
        });
        const doc = await task.promise;
        if (active) setPdf(doc);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      void task?.destroy();
      worker.destroy();
      port.terminate();
    };
  }, [id, document]);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !pdf) return;
    let active = true;
    viewport.current?.scrollTo(0, 0);
    let cancel: (() => void) | undefined;
    void pdf
      .getPage(page)
      .then(async (item) => {
        if (!active) return;
        const size = item.getViewport({ scale: 1 });
        const viewport = item.getViewport({
          scale: Math.min(2, 3200 / Math.max(size.width, size.height)),
        });
        surface.width = viewport.width;
        surface.height = viewport.height;
        const render = item.render({ canvas: surface, viewport });
        cancel = () => render.cancel();
        await render.promise;
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      cancel?.();
    };
  }, [pdf, page]);
  if (failed)
    return <p role="alert">Could not display this PDF. It may be damaged or password protected.</p>;
  return (
    <section aria-label="PDF document" className="bp-pdf">
      {pdf ? (
        <div className="bp-pdf-tools">
          <div>
            <button
              type="button"
              aria-label="Previous page"
              title="Previous page"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <input
              key={page}
              type="number"
              aria-label="Page number"
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                const field = event.currentTarget;
                if (field.reportValidity()) {
                  setPage(field.valueAsNumber);
                  field.blur();
                }
              }}
              min={1}
              max={pdf.numPages}
              required
              defaultValue={page}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => (event.currentTarget.value = String(page))}
            />
            <span>/ {pdf.numPages}</span>
            <button
              type="button"
              aria-label="Next page"
              title="Next page"
              disabled={page >= pdf.numPages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <div>
            <button
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoom === 50}
              onClick={() => setZoom(zoom - 25)}
            >
              <Minus size={16} />
            </button>
            <button aria-label="Reset zoom" title="Fit to width" onClick={() => setZoom(100)}>
              {zoom}%
            </button>
            <button
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoom === 400}
              onClick={() => setZoom(zoom + 25)}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>
      ) : (
        <p role="status">Opening PDF...</p>
      )}
      <div ref={viewport} className="bp-pdf-pages">
        <canvas ref={canvas} aria-label={"PDF page " + page} style={{ width: zoom + "%" }} />
      </div>
    </section>
  );
}
