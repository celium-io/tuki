import { useEffect, useState, useRef } from "react";
import { getDocument, PDFWorker, type PDFDocumentProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { browser } from "./client";

// Parse in the worker, paint one bounded canvas. Never mount document HTML,
// links, forms, attachments or the scripting manager.
export default function PdfPage({ id, document }: { id: string; document: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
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
      <div className="bp-dialog-actions">
        <button className="bp-render" disabled={page === 1} onClick={() => setPage(page - 1)}>
          Previous page
        </button>
        <span>{pdf ? page + " / " + pdf.numPages : "Opening PDF..."}</span>
        <button
          className="bp-render"
          disabled={!pdf || page >= pdf.numPages}
          onClick={() => setPage(page + 1)}
        >
          Next page
        </button>
      </div>
      <canvas ref={canvas} aria-label={"PDF page " + page} />
    </section>
  );
}
