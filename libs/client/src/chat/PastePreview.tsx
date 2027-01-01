import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { useHost } from "../host/host";
import type { Thread } from "./history";
import type { Conversation } from "./store";
import { attachmentSize } from "./promptText";

export const pasteThreshold = 32 * 1024;

function excerpt(data: string) {
  const sample = data.slice(0, 4096);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(sample), (c) => c.charCodeAt(0));
  } catch {
    return "Preview unavailable. Check the original text.";
  }
  const more = sample.length < data.length;
  return new TextDecoder().decode(bytes, { stream: more }) + (more ? "…" : "");
}

export function PastePreview({
  thread,
  images,
}: {
  thread: Thread;
  images: Conversation["images"];
}) {
  const host = useHost();
  const [review, setReview] = useState<{ id: string; thread: Thread }>();
  const [busy, setBusy] = useState(false);
  const pasted = thread.draftFiles?.flatMap((file, index) => {
    const item = images.find((image) => image.id === file.id);
    return item?.mimeType === "text/plain" && !item.stored && item.name === "Pasted text.txt"
      ? [{ item, index }]
      : [];
  });
  if (!pasted?.length) return null;
  const selected = pasted.find(({ item }) => item.id === review?.id)?.item;
  async function insert() {
    if (!review || busy) return;
    setBusy(true);
    try {
      await host.platform.remote.syncDraft(thread.id);
      const current = host.chats.getState().threads[thread.id];
      if (
        !current ||
        current.draftRevision === undefined ||
        current.draftGeneration === undefined ||
        current.draft !== review.thread.draft ||
        current.draftGeneration !== review.thread.draftGeneration
      )
        throw new Error("The draft changed. Review the attachment again.");
      await host.platform.remote.request({
        type: "thread",
        threadId: thread.id,
        handoffPosition: review.thread.handoffPosition,
        action: {
          type: "insertTextFile",
          id: review.id,
          revision: current.draftRevision,
          generation: current.draftGeneration,
          files: review.thread.draftFiles ?? [],
        },
      });
      setReview(undefined);
    } catch (error) {
      host.report(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open={!!selected}
      onOpenChange={(open) => {
        if (!open) setReview(undefined);
      }}
    >
      <div className="paste-previews">
        {pasted.map(({ item, index }) => (
          <Dialog.Trigger key={item.id} asChild>
            <button
              type="button"
              className="text-action"
              onClick={() => setReview({ id: item.id, thread })}
            >
              Preview pasted text {index + 1} · {attachmentSize(item.data)}
            </button>
          </Dialog.Trigger>
        ))}
      </div>
      {selected && (
        <Dialog.Portal>
          <Dialog.Overlay className="shade approval-shade" />
          <Dialog.Content className="dialog approval-review paste-review">
            <Dialog.Title>Pasted text · {attachmentSize(selected.data)}</Dialog.Title>
            <pre dir="auto">{excerpt(selected.data)}</pre>
            <Dialog.Description>
              Inserting the entire file replaces the attachment and may slow down typing.
            </Dialog.Description>
            <div className="row">
              <Dialog.Close asChild>
                <button type="button" className="soft-btn">
                  Keep file
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="soft-btn"
                disabled={busy}
                onClick={() => void insert()}
              >
                Insert as text
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
