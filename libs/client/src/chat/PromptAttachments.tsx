import type { AttachmentShare } from "@tuki/protocol";
import { DocumentAttachment } from "../media/DocumentAttachment";
import { Media } from "../media/Media";
import { FileText, LoaderCircle, X } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { createStore } from "zustand";
import { hostStore, perHost, useHost } from "../host/host";
import { imageUrl, playable, type Thread } from "./history";
import { attachmentSize } from "./promptText";
import { type Conversation, useChatActions } from "./store";

import { attachmentLimit, inlineLimit, uploadFiles } from "./upload";

// Local file reads can outlive the selected composer. Serialize batches per
// thread, including the server acknowledgement, so a second paste stays second.
type Reading = { file: File; percent: number; cancel: () => void };
type Batch = {
  id: string;
  progress: Map<File, number>;
  controller: AbortController;
  files: File[];
  done: Promise<boolean>;
  interrupted?: boolean;
  provider: Thread["provider"];
  handoff: Thread["handoffPosition"];
  receipt?: AttachmentShare | null;
};
const readsFor = perHost((host) => {
  const reads = createStore<{ batches: Batch[] }>(() => ({ batches: [] }));
  // A deletion while offline can arrive as an absence from the next snapshot.
  host.chats.subscribe((next, previous) => {
    const { batches } = reads.getState();
    if (!batches.length || next.threads === previous.threads || next.disconnected) return;
    const live = batches.filter((batch) => {
      if (next.threads[batch.id]) return true;
      batch.controller.abort();
      return false;
    });
    if (live.length !== batches.length) reads.setState({ batches: live });
  });
  return reads;
});
const useReads = hostStore(readsFor);

export function useReadingAttachments(id: string) {
  return useReads((state) => state.batches.some((batch) => batch.id === id));
}

export function useAttachments(thread: Thread, images: Conversation["images"]) {
  const { attachImages, pendingPaste, uploadAction } = useChatActions();
  const { id } = thread;
  const host = useHost();
  const reads = readsFor(host);
  const batches = useReads((state) => state.batches);
  const reading = useMemo(
    () =>
      batches
        .filter((batch) => batch.id === id && !batch.interrupted)
        .flatMap((batch) =>
          batch.files.map((file) => ({
            file,
            percent: batch.progress.get(file) ?? 0,
            cancel: () => batch.controller.abort(),
          })),
        ),
    [batches, id],
  );
  function remove(batch: Batch) {
    reads.setState((s) => ({ batches: s.batches.filter((b) => b !== batch) }));
  }
  const interrupted = batches.filter((b) => b.id === id && b.interrupted);
  /** Refuse invalid batches immediately. Accepted batches resolve after the server replies. */
  function attach(list: FileList | File[], caret?: number, before?: string, retry?: Batch) {
    const files = Array.from(list);
    if (!files.length) return false;
    const prior = reads.getState().batches.filter((batch) => batch.id === id && !batch.interrupted);
    const limit = attachmentLimit(host.chats.getState().attachmentLimitMiB);
    if (files.some((file) => file.size > limit.bytes)) {
      host.report("Choose a file of up to " + limit.label + ".");
      return false;
    }
    if (prior.reduce((n, batch) => n + batch.files.length, 0) + files.length + images.length > 8) {
      host.report("Attach up to eight files.");
      return false;
    }
    const controller = new AbortController();
    const progress = new Map<File, number>();
    const paste = caret === undefined ? undefined : pendingPaste(thread, caret, before);
    async function upload() {
      await prior.at(-1)?.done;
      const existing = host.chats.getState().chats[id]?.images ?? images;
      return uploadFiles(
        files,
        (action) => uploadAction(thread, action),
        (added) => {
          // Assign only at commit so a queued upload sees its predecessor's receipt.
          const last = host.chats.getState().threads[id]?.lastUpload;
          batch.receipt =
            retry?.receipt ??
            (last === undefined
              ? null
              : {
                  id: crypto.randomUUID(),
                  revision: (last?.revision ?? 0) + 1,
                });
          return attachImages(thread, added, paste?.insertion, batch.receipt ?? undefined);
        },
        (file, percent) => {
          if (progress.get(file) === percent) return;
          progress.set(file, percent);
          reads.setState((s) => ({ batches: [...s.batches] }));
        },
        controller.signal,
        inlineLimit - existing.reduce((n, i) => n + Math.ceil((i.data.length * 3) / 4), 0),
      );
    }
    const batch: Batch = {
      id,
      files,
      controller,
      progress,
      provider: thread.provider,
      handoff: thread.handoffPosition,
      receipt: retry?.receipt,
      done: upload()
        .catch((error) => {
          if (!controller.signal.aborted) host.report(error);
          return false;
        })
        .then((ok) => {
          if (!ok && !controller.signal.aborted && host.chats.getState().disconnected) {
            batch.interrupted = true;
            reads.setState((s) => ({ batches: [...s.batches] }));
          }
          return ok;
        })
        .finally(() => {
          paste?.release();
          if (!batch.interrupted) remove(batch);
        }),
    };
    reads.setState((s) => ({ batches: [...s.batches, batch] }));
    return batch.done;
  }
  const recovery = interrupted.map((batch, index) => {
    const last = thread.lastUpload;
    const saved =
      batch.receipt && last?.id === batch.receipt.id && last.revision === batch.receipt.revision;
    const safe =
      batch.provider === thread.provider &&
      batch.handoff === thread.handoffPosition &&
      (batch.receipt === undefined ||
        (batch.receipt &&
          last !== undefined &&
          (last?.revision ?? 0) + 1 === batch.receipt.revision));
    return (
      <div className="attachment-recovery" key={index}>
        <small role="status">
          {saved ? "Already attached" : "Upload interrupted"}{" "}
          <bdi>{batch.files.map((file) => file.name).join(", ")}</bdi>{" "}
          {!saved &&
            (safe
              ? "Retrying adds the files at the end."
              : "Check the draft before attaching again.")}
        </small>
        {safe && (
          <button
            className="soft-btn"
            disabled={host.chats.getState().disconnected}
            onClick={() => {
              remove(batch);
              if (!attach(batch.files, undefined, undefined, batch))
                reads.setState((s) => ({ batches: [...s.batches, batch] }));
            }}
          >
            Retry attachment
          </button>
        )}
        <button className="soft-btn" onClick={() => remove(batch)}>
          Dismiss
        </button>
      </div>
    );
  });
  return { reading, attach, recovery };
}

function revealFile(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

// Reuse the thumbnail data URLs during typing and streaming.
export const PromptAttachments = memo(function PromptAttachments({
  id,
  images,
  reading,
}: {
  id: string;
  images: Conversation["images"];
  reading: Reading[];
}) {
  const { removeImage } = useChatActions();
  const [review, setReview] = useState<string>();
  return (
    <div className="attachments">
      {images.map((image, index) => {
        const remove = () => void removeImage(id, image.id);
        if (playable(image)) {
          const name = image.name || "Pasted image";
          return (
            <div className="attachment draft-file" key={image.id}>
              <Media file={image} group={images} alt={name}>
                {image.mimeType.startsWith("image/") && <img src={imageUrl(image)} alt="" />}
                <bdi>{name}</bdi>
              </Media>
              <button
                type="button"
                onClick={remove}
                aria-label={
                  (image.mimeType.startsWith("video/") ? "Remove video, " : "Remove image, ") + name
                }
                title={"Remove " + name}
              >
                <X />
              </button>
            </div>
          );
        }
        const name = image.name || image.mimeType;
        const position = index + 1;
        const size = attachmentSize(image.data, image.stored?.size);
        const details = image.name ? image.mimeType + " · " + size : size;
        const open = review === image.id;
        // Keep a short trailing word or extension visible beside a clipped prefix.
        const tail = !open && name.length > 22 && name.match(/[ ._-].{1,12}$/u)?.[0];
        const duplicate = images.some(
          (other) => other.id !== image.id && (other.name || other.mimeType) === name,
        );
        const label = "Remove attachment, " + name + (duplicate ? `, ${position}, ${size}` : "");
        return (
          <div key={image.id} className="attachment draft-file" ref={open ? revealFile : undefined}>
            <button
              type="button"
              aria-expanded={open}
              aria-label={`Review attachment ${position} ${name} ${details}`}
              onClick={() => setReview(open ? undefined : image.id)}
            >
              {images.length > 1 ? <span>{position} </span> : <FileText />}
              <bdi>
                {tail ? (
                  <>
                    <span>{name.slice(0, -tail.length)}</span>
                    {tail}
                  </>
                ) : (
                  name
                )}
              </bdi>
              {open && <small> {details}</small>}
            </button>
            {open && <DocumentAttachment file={image} />}
            <button type="button" aria-label={label} title={label} onClick={remove}>
              <X />
            </button>
          </div>
        );
      })}
      {reading.map(({ file, percent, cancel }, index) => (
        <span className="attachment" role="status" key={index}>
          <LoaderCircle className="spin" />
          <bdi>{file.name || "Attaching file…"}</bdi>
          <span>{percent}%</span>
          <button type="button" aria-label={"Cancel upload batch, " + file.name} onClick={cancel}>
            <X />
          </button>
        </span>
      ))}
    </div>
  );
});
