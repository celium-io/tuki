import { useEffect, useRef, useState } from "react";
import { browser, type Transfer } from "./client";
import { rememberDownload } from "./Downloads";
import type { TransferAction } from "@tuki/protocol";

type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};
function request(event: Transfer, action: TransferAction) {
  return browser.request({ type: "transfer", id: event.tab, ticket: event.ticket, action });
}
function cancel(event: Transfer) {
  void request(event, { type: "cancel" }).catch(() => {});
}

class TransferError extends Error {}

async function save(
  event: Transfer,
  signal: AbortSignal,
  progress: (n: number) => void,
  committing: () => void,
) {
  if (event.offer.type !== "download") throw new Error("No download available.");
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (!picker)
    throw new TransferError(
      "This browser cannot stream a file to disk. Use a secure browser window with a save picker.",
    );
  const file = await picker.call(window, { suggestedName: event.offer.name });
  signal.throwIfAborted();
  const output = await file.createWritable();
  const writer = output.getWriter();
  let offset = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const data = await request(event, { type: "read", offset });
      signal.throwIfAborted();
      if (!data) break;
      const chunk = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      await writer.write(chunk);
      offset += chunk.length;
      progress(offset);
    }
    signal.throwIfAborted();
    committing();
    await writer.close();
    rememberDownload(file.name, offset);
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

export function TransferPrompt({ id }: { id: string }) {
  const [event, setEvent] = useState<Transfer>();
  const [file, setFile] = useState<File>();
  const [working, setWorking] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [received, setReceived] = useState(0);
  const [notice, setNotice] = useState("");
  const current = useRef<{ event: Transfer; controller: AbortController } | undefined>(undefined);
  useEffect(() => {
    const off = browser.onTransfer((next) => {
      if (next.tab !== id) return;
      current.current?.controller.abort();
      current.current = { event: next, controller: new AbortController() };
      setFile(undefined);
      setWorking(false);
      setCommitting(false);
      setReceived(0);
      setNotice("");
      setEvent(next);
    });
    return () => {
      off();
      if (current.current) {
        current.current.controller.abort();
        cancel(current.current.event);
        current.current = undefined;
      }
    };
  }, [id]);
  if (!event)
    return notice ? (
      <div role="status" className="bp-errors">
        {notice}{" "}
        <button className="soft-btn" onClick={() => setNotice("")}>
          Dismiss
        </button>
      </div>
    ) : null;
  function finish(message: string) {
    if (!event || current.current?.event !== event) return;
    current.current.controller.abort();
    current.current = undefined;
    setEvent(undefined);
    setFile(undefined);
    setWorking(false);
    setNotice(message);
  }
  async function confirm() {
    if (!event || working || current.current?.event !== event) return;
    const { signal } = current.current.controller;
    setWorking(true);
    try {
      if (event.offer.type === "download") {
        await save(event, signal, setReceived, () => setCommitting(true));
        finish("Download saved.");
      } else if (file) {
        if (file.size > 2 * 1024 * 1024) throw new TransferError("Choose a file up to 2 MiB.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 16384)
          binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
        signal.throwIfAborted();
        await request(event, { type: "upload", name: file.name, data: btoa(binary) });
        finish("File added to the page.");
      }
    } catch (error) {
      if (signal.aborted) return;
      cancel(event);
      finish(
        error instanceof DOMException && error.name === "AbortError"
          ? "Transfer cancelled."
          : error instanceof TransferError
            ? error.message
            : "Transfer failed. Check the file permissions and available space.",
      );
    }
  }
  return (
    <section className="bp-errors" aria-label="File transfer">
      {event.offer.type === "upload" ? (
        <label>
          Choose a file up to 2 MiB for <bdi>{event.origin}</bdi>
          <input
            type="file"
            disabled={working}
            onChange={(e) => setFile(e.currentTarget.files?.[0])}
          />
        </label>
      ) : (
        <p>
          Save <bdi>{event.offer.name}</bdi> from <bdi>{event.origin}</bdi>?
          {working && (
            <progress
              aria-label="Download progress"
              max={event.offer.total || 1}
              value={event.offer.total ? received : undefined}
            />
          )}
        </p>
      )}
      <div>
        <button
          type="button"
          className="soft-btn"
          disabled={committing || (working && event.offer.type === "upload")}
          onClick={() => {
            cancel(event);
            finish("Transfer cancelled.");
          }}
        >
          Cancel transfer
        </button>
        <button
          type="button"
          className="soft-btn"
          disabled={working || (event.offer.type === "upload" && !file)}
          onClick={() => void confirm()}
        >
          {event.offer.type === "upload" ? "Upload file" : "Save as"}
        </button>
      </div>
    </section>
  );
}
