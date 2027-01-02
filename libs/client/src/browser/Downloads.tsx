import { useEffect, useState, useSyncExternalStore } from "react";
import type { BrowserDownload } from "@tuki/protocol";
import type { Platform } from "../platform/platform";

function bytes(count: number) {
  if (count < 1024) return count + " B";
  if (count < 1024 * 1024) return Math.ceil(count / 1024) + " KiB";
  return (count / (1024 * 1024)).toFixed(1) + " MiB";
}

// A web save handle is a capability. Keep only the display name and size
// in this window, never the handle, origin, ticket or full destination.
let history: { name: string; size: number; id: number }[] = [];
const changes = new EventTarget();
function subscribe(listener: () => void) {
  changes.addEventListener("saved", listener);
  return () => changes.removeEventListener("saved", listener);
}
export function rememberDownload(name: string, size: number) {
  history = [{ name, size, id: (history[0]?.id ?? 0) + 1 }, ...history.slice(0, 23)];
  changes.dispatchEvent(new Event("saved"));
}

export function Downloads({ api }: { api: Platform["browser"] }) {
  const streamed = useSyncExternalStore(subscribe, () => history);
  const [rows, setRows] = useState<BrowserDownload[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!api.downloads || !api.onDownloads) return;
    let initial = true;
    const stop = api.onDownloads((rows) => {
      initial = false;
      setRows(rows);
    });
    void api
      .downloads()
      .then((rows) => {
        if (initial) setRows(rows);
      })
      .catch(() => {
        if (initial) setError("Could not read downloads.");
      });
    return () => {
      initial = false;
      stop();
    };
  }, [api]);
  if (!rows.length && !streamed.length && !error) return null;
  async function action(id: string, action: "cancel" | "reveal") {
    setError("");
    try {
      await api.download!(id, action);
    } catch {
      setError("This download is no longer available.");
    }
  }
  return (
    <details className="bp-errors bp-downloads">
      <summary>
        Downloads ({rows.length + streamed.length}){" "}
        {rows[0]?.status === "saving" && bytes(rows[0].received)}
      </summary>
      {error && <p role="alert">{error}</p>}
      {streamed.map((row) => (
        <div key={row.id}>
          <bdi>{row.name}</bdi> · Saved in this browser · {bytes(row.size)}
        </div>
      ))}
      {rows.map((row) => (
        <div key={row.id}>
          <span>
            <bdi>{row.name}</bdi>
            {" · "}
            {row.status === "saving" ? (
              <>
                {bytes(row.received)} {row.total > 0 && "of " + bytes(row.total)}
                <progress
                  aria-label={"Saving " + row.name}
                  max={row.total || 1}
                  value={row.total ? row.received : undefined}
                />
              </>
            ) : (
              {
                saved: "Saved",
                cancelled: "Cancelled",
                failed: "Download failed",
                unmarked:
                  "Saved, but the system could not mark this file as coming from the internet.",
              }[row.status]
            )}
          </span>
          {row.status === "saving" && (
            <button
              type="button"
              className="soft-btn"
              onClick={() => void action(row.id, "cancel")}
            >
              Cancel download
            </button>
          )}
          {row.status === "saved" && (
            <button
              type="button"
              className="soft-btn"
              onClick={() => void action(row.id, "reveal")}
            >
              Show in folder
            </button>
          )}
        </div>
      ))}
    </details>
  );
}
