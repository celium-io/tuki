import { useHost } from "../host/host";
import * as Dialog from "@radix-ui/react-dialog";
import { History, X } from "lucide-react";
import { PatchExcerpt } from "./PatchExcerpt";
import { useState } from "react";
import type { CheckpointAction, CheckpointPreview, CodeCheckpoint } from "@tuki/protocol";

type Selection = CodeCheckpoint & CheckpointPreview & { patch: string | undefined };

export function CodeCheckpoints({
  threadId,
  root,
  disabled,
  restored,
}: {
  threadId: string;
  root: string;
  disabled: boolean;
  restored: (path: string) => void;
}) {
  const host = useHost();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<CodeCheckpoint[]>([]);
  const [selected, setSelected] = useState<Selection>();
  const request = <A extends CheckpointAction>(action: A) =>
    host.platform.remote.request({ type: "codeCheckpoints", threadId, root, action });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setSelected(undefined);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function load() {
    setSelected(undefined);
    setItems([]);
    void run(async () => setItems(await request({ type: "list" })));
  }

  async function preview(item: CodeCheckpoint) {
    const [{ createTwoFilesPatch }, result] = await Promise.all([
      import("diff"),
      request({ type: "preview", id: item.id }),
    ]);
    const patch = createTwoFilesPatch(
      "Current",
      "Restored",
      result.current,
      result.restored,
      undefined,
      undefined,
      {
        maxEditLength: 600,
        timeout: 60,
        headerOptions: { includeIndex: false, includeUnderline: false, includeFileHeaders: true },
      },
    );
    setSelected({ ...item, ...result, patch });
  }

  async function restore(item: Selection) {
    await request({ type: "restore", id: item.id, preview: item.preview });
    setSelected(undefined);
    setOpen(false);
    restored(item.path);
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (next) load();
        else setSelected(undefined);
      }}
    >
      <Dialog.Trigger
        className="ws-action"
        title="Code checkpoints"
        aria-label="Code checkpoints"
        disabled={disabled || !threadId}
      >
        <History size={15} />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-confirm ws-repo ws-checkpoints"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Dialog.Title>Code checkpoints</Dialog.Title>
          <Dialog.Close
            className="ws-action ws-repo-close"
            aria-label="Close checkpoints"
            disabled={busy}
          >
            <X size={16} />
          </Dialog.Close>
          <Dialog.Description>
            {selected
              ? "Review the changes below. Restoring replaces only this file and keeps the conversation."
              : "When an agent asks Tuki to replace a Git-tracked text file up to 64 KiB, Tuki keeps the last edit for up to eight files in this thread until the server stops."}
          </Dialog.Description>
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">{selected ? "Restoring file…" : "Checking files…"}</p>}
          {selected ? (
            <>
              <strong>
                <bdi>{selected.path}</bdi>
              </strong>
              {selected.lineEndings && <p>{selected.lineEndings}</p>}
              {selected.patch !== undefined ? (
                <PatchExcerpt text={selected.patch} label="Restore preview" />
              ) : (
                <>
                  <p>Line comparison unavailable. Review both full versions before restoring.</p>
                  <FileVersion label="Current file" text={selected.current} />
                  <FileVersion label="After restore" text={selected.restored} />
                </>
              )}
              <div className="row">
                <button className="soft-btn" disabled={busy} onClick={() => setSelected(undefined)}>
                  Cancel
                </button>
                <button
                  className="primary-btn"
                  disabled={busy}
                  onClick={() => void run(() => restore(selected))}
                >
                  Restore file
                </button>
              </div>
            </>
          ) : (
            <>
              {!items.length && !busy && !error && (
                <p>
                  No eligible edits yet. Direct agent edits, shell commands and new files do not
                  create checkpoints. Review those edits in Changes.
                </p>
              )}
              {items.map((item) => (
                <button
                  key={item.id}
                  className="ws-checkpoint"
                  disabled={busy}
                  onClick={() => void run(() => preview(item))}
                >
                  <bdi>{item.path}</bdi> <span>Preview</span>
                </button>
              ))}
              {error && (
                <button className="soft-btn" disabled={busy} onClick={load}>
                  Refresh checkpoints
                </button>
              )}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function FileVersion({ label, text }: { label: string; text: string }) {
  return (
    <div className="ws-checkpoint-version">
      <strong>{label}</strong>
      <pre tabIndex={0} role="region" aria-label={label}>
        {text}
      </pre>
    </div>
  );
}
