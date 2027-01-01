import { useEffect, useState, useRef } from "react";
import { AreaSelection } from "../media/AreaSelection";
import { useHost } from "../host/host";
import { decodePart, readParts, type Part } from "../workspace/parts";
import "./pdf.css";
import { getDocument, PDFDataRangeTransport, PDFWorker, type PDFDocumentProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { browser } from "./client";

// Parse in the worker, paint one bounded canvas. Never mount document HTML,
// links, forms, attachments or the scripting manager.
export default function PdfPage(
  props:
    | { id: string; document: string }
    | { source: { root: string; first: Part }; choose: (selection: string) => void }
    | { bytes: Uint8Array },
) {
  const host = useHost();
  const id = "id" in props ? props.id : "";
  const document = "document" in props ? props.document : "";
  const first = "source" in props ? props.source.first : undefined;
  const root = "source" in props ? props.source.root : "";
  const bytes = "bytes" in props ? props.bytes : undefined;
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [mark, setMark] = useState(false);
  const [zoom, setZoom] = useState(100);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    const cancelReads = new AbortController();
    const port = new PdfWorker();
    const worker = PDFWorker.create({ port });
    let task: ReturnType<typeof getDocument> | undefined;
    async function load() {
      if (first) {
        const range = new PDFDataRangeTransport(first.size, decodePart(first));
        range.requestDataRange = (begin, end) => {
          // PDF.js resolves one range reader per callback, even for multi-part reads.
          void readParts(host, root, first, cancelReads.signal, undefined, begin, end)
            .then((data) => {
              if (active) range.onDataRange(begin, data);
            })
            .catch(() => {
              if (active) {
                setFailed(true);
                void task?.destroy();
              }
            });
        };
        return { range, rangeChunkSize: 256 * 1024, disableStream: true, disableAutoFetch: true };
      }
      if (bytes) return { data: bytes.slice() };
      const encoded = await browser.request({ type: "readPdf", id, document });
      if (!encoded) throw Error();
      return { data: Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)) };
    }
    void load()
      .then(async (input) => {
        if (!active) return;
        task = getDocument({
          worker,
          ...input,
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
      cancelReads.abort();
      void task?.destroy();
      worker.destroy();
      port.terminate();
    };
  }, [id, document, first, root, host, bytes]);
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
          {"choose" in props && (
            <button aria-pressed={mark} onClick={() => setMark(!mark)}>
              {mark ? "Cancel selection" : "Select area"}
            </button>
          )}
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
        <div style={{ width: zoom + "%", position: "relative", margin: "auto" }}>
          <canvas ref={canvas} aria-label={"PDF page " + page} style={{ width: "100%" }} />
          {mark && "choose" in props && (
            <AreaSelection
              key={page}
              label={"Page " + page}
              choose={(value) => {
                props.choose(value);
                setMark(false);
              }}
            />
          )}
        </div>
      </div>
    </section>
  );
}
