import { useEffect, useState } from "react";

export function Diagram({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    if (!open || source.length > 16384) return;
    let worker: Worker;
    let timeout: number;
    function finish(svg?: string) {
      worker?.terminate();
      window.clearTimeout(timeout);
      setUrl(svg ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) : null);
    }
    try {
      worker = new Worker(new URL("./diagram.worker.ts", import.meta.url), { type: "module" });
      timeout = window.setTimeout(() => finish(), 5000);
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = () => finish();
      worker.postMessage(source);
    } catch {
      finish();
    }
    return () => {
      worker?.terminate();
      window.clearTimeout(timeout);
    };
  }, [open, source]);
  return (
    <div className="diagram">
      <button
        className="soft-btn"
        aria-expanded={open}
        onClick={() => {
          setUrl(undefined);
          setOpen(!open);
        }}
      >
        {open ? "Close preview" : "Preview diagram"}
      </button>
      {open &&
        (url ? (
          <img alt="Mermaid diagram" src={url} />
        ) : (
          <span role="status">
            {url === null || source.length > 16384
              ? "Couldn’t preview this diagram. The source is below."
              : "Preparing diagram…"}
          </span>
        ))}
    </div>
  );
}
