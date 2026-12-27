import { FileText, LoaderCircle, X } from "lucide-react";
import { memo, useMemo } from "react";
import { createStore } from "zustand";
import { hostStore, perHost, useHost } from "../host/host";
import { imageUrl, type Thread } from "./history";
import { type Conversation, useChatActions } from "./store";

export const supported = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "audio/mpeg",
  "audio/wav",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "text/plain",
  "text/markdown",
  "application/json",
  "application/pdf",
];

function readAttachment(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const url = reader.result;
      if (typeof url === "string") resolve(url.slice(url.indexOf(",") + 1));
      else reject(new Error("Could not read the attachment. Choose the file again."));
    };
    reader.readAsDataURL(file);
  });
}

// Local file reads can outlive the selected composer. Serialize batches per
// thread, including the server acknowledgement, so a second paste stays second.
type Batch = { id: string; files: File[]; done: Promise<boolean>; interrupted?: boolean };
const readsFor = perHost(() => createStore<{ batches: Batch[] }>(() => ({ batches: [] })));
const useReads = hostStore(readsFor);

export function useReadingAttachments(id: string) {
  return useReads((state) => state.batches.some((batch) => batch.id === id));
}

export function useAttachments(thread: Thread, images: Conversation["images"]) {
  const { attachImages, pendingPaste } = useChatActions();
  const { id } = thread;
  const host = useHost();
  const reads = readsFor(host);
  const batches = useReads((state) => state.batches);
  const reading = useMemo(
    () =>
      batches
        .filter((batch) => batch.id === id && !batch.interrupted)
        .flatMap((batch) => batch.files),
    [batches, id],
  );
  function remove(batch: Batch) {
    reads.setState((s) => ({ batches: s.batches.filter((b) => b !== batch) }));
  }
  const interrupted = batches.filter((b) => b.id === id && b.interrupted);
  /** Refuse invalid batches immediately. Accepted batches resolve after the server replies. */
  function attach(list: FileList | File[], caret?: number, before?: string) {
    const files = Array.from(list);
    if (!files.length) return false;
    if (files.some((file) => !supported.includes(file.type))) {
      host.report("Choose an image, audio clip, text document, JSON or PDF.");
      return false;
    }
    const prior = reads.getState().batches.filter((batch) => batch.id === id);
    const all = [...prior.flatMap((batch) => batch.files), ...files];
    const total = all.reduce(
      (size, file) => size + 4 * Math.ceil(file.size / 3),
      images.reduce((size, i) => size + i.data.length, 0),
    );
    if (all.length + images.length > 8 || total > 12 * 1024 * 1024) {
      host.report("Attach up to eight files totaling 9 MiB.");
      return false;
    }
    const paste = caret === undefined ? undefined : pendingPaste(thread, caret, before);
    async function upload() {
      await prior.at(-1)?.done;
      const added = await Promise.all(
        files.map(async (file) => ({
          mimeType: file.type,
          name: file.name.split(/[\\/]/).at(-1)?.trim() || undefined,
          data: await readAttachment(file),
        })),
      );
      return attachImages(thread, added, paste?.insertion);
    }
    const batch: Batch = {
      id,
      files,
      done: upload()
        .catch((error) => {
          host.report(error);
          return false;
        })
        .then((ok) => {
          if (!ok && host.platform.phone && host.chats.getState().disconnected) {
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
  const recovery = interrupted.map((batch, index) => (
    <div className="attachment-recovery" key={index}>
      <small>
        Upload interrupted. Check for <bdi>{batch.files.map((file) => file.name).join(", ")}</bdi>{" "}
        before retrying. Retrying adds the file at the end.
      </small>
      <button
        className="soft-btn"
        disabled={host.chats.getState().disconnected}
        onClick={() => {
          remove(batch);
          if (!attach(batch.files)) reads.setState((s) => ({ batches: [...s.batches, batch] }));
        }}
      >
        Retry attachment
      </button>
      <button className="soft-btn" onClick={() => remove(batch)}>
        Dismiss
      </button>
    </div>
  ));
  return { reading, attach, recovery };
}

// Reuse the thumbnail data URLs during typing and streaming.
export const PromptAttachments = memo(function PromptAttachments({
  id,
  images,
  reading,
}: {
  id: string;
  images: Conversation["images"];
  reading: File[];
}) {
  const { removeImage } = useChatActions();
  return (
    <div className="attachments">
      {images.map((image) => {
        const picture = image.mimeType.startsWith("image/");
        const name = image.name || (picture ? "Pasted image" : image.mimeType);
        const label = picture ? "Remove image" : "Remove attachment";
        return (
          <button
            className="attachment"
            key={image.id}
            onClick={() => void removeImage(id, image.id)}
            aria-label={label + ", " + name}
            title={"Remove " + name}
          >
            {picture ? <img src={imageUrl(image)} alt="" /> : <FileText />}
            <bdi>{name}</bdi>
            <X />
          </button>
        );
      })}
      {reading.map((file, index) => (
        <span className="attachment" role="status" key={index}>
          <LoaderCircle className="spin" />
          <bdi>{file.name || "Attaching file…"}</bdi>
        </span>
      ))}
    </div>
  );
});
