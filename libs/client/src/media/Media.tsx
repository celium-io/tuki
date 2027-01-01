import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Copy, Download, Play, X } from "lucide-react";
import { useRef, useState, useEffect, type ReactNode } from "react";
import type { PromptImage } from "@tuki/protocol";
import { useHost } from "../host/host";
import { imageUrl, isTranscriptImage } from "../chat/history";
import { Picture } from "./Picture";
import "./media.css";

export function playable(mime: string) {
  return isTranscriptImage(mime) || /^video\/(mp4|webm)$/.test(mime);
}

type MediaFile = PromptImage | { name: string; mimeType: string; blob: Blob; url: string };
function mediaUrl(file: MediaFile) {
  return "url" in file ? file.url : imageUrl(file);
}

function original(file: MediaFile) {
  if ("blob" in file) return file.blob;
  const binary = atob(file.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: file.mimeType });
}

async function png(file: MediaFile) {
  if (file.mimeType === "image/png") return original(file);
  const image = new Image();
  image.src = mediaUrl(file);
  await image.decode();
  if (image.naturalWidth * image.naturalHeight > 32000000) throw Error();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), "image/png"),
  );
}

function MediaActions({ file }: { file: MediaFile }) {
  const { platform } = useHost();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  async function run(copy: boolean) {
    setNotice("");
    setPending(true);
    try {
      if (copy) {
        if (platform.copyImage)
          await platform.copyImage(new Uint8Array(await (await png(file)).arrayBuffer()));
        else await navigator.clipboard.write([new ClipboardItem({ "image/png": png(file) })]);
        setNotice("Copied");
        return;
      }
      const ext = file.mimeType.split("/")[1] as "jpeg" | "png" | "gif" | "webp" | "mp4" | "webm";
      const name =
        (file.name
          ?.replace(/[^\p{Letter}\p{Number} ._-]/gu, "_")
          .replace(/\.[^.]*$/, "")
          .slice(0, 100) || "attachment") +
        "." +
        ext;
      const blob = original(file);
      if (platform.saveFile)
        return await platform.saveFile(name, new Uint8Array(await blob.arrayBuffer()));
      const share = { files: [new File([blob], name, { type: file.mimeType })] };
      if (platform.phone && navigator.canShare?.(share)) {
        await navigator.share(share);
        return;
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        setNotice(copy ? "Could not copy. Try Save." : "Could not save this file.");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      {notice && (
        <span role="status" className="media-notice">
          {notice}
        </span>
      )}
      {isTranscriptImage(file.mimeType) &&
        (platform.copyImage || (!!navigator.clipboard && typeof ClipboardItem !== "undefined")) && (
          <button disabled={pending} onClick={() => void run(true)} aria-label="Copy image">
            <Copy />
            Copy
          </button>
        )}
      <button disabled={pending} onClick={() => void run(false)}>
        <Download />
        Save
      </button>
    </>
  );
}

export function Media({
  file,
  group,
  alt,
  children,
}: {
  file: MediaFile;
  group?: readonly MediaFile[];
  alt: string;
  children?: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [selection, select] = useState<MediaFile>();
  const items = selection ? (group ?? [file]).filter((item) => playable(item.mimeType)) : [];
  const index = items.findIndex(
    (item) =>
      item === selection ||
      (selection &&
        "id" in selection &&
        "id" in item &&
        !!selection.id &&
        item.id === selection.id),
  );
  const active = items[index];
  useEffect(() => {
    if (selection && !active) select(undefined);
  }, [selection, active]);
  const name = active?.name || (active === file ? alt : "Attachment " + ((index ?? 0) + 1));
  function move(delta: number) {
    select(items[index + delta] ?? active);
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="media-trigger"
        aria-label={"Preview " + alt}
        onClick={() => select(file)}
      >
        {children ??
          (isTranscriptImage(file.mimeType) ? (
            <img src={mediaUrl(file)} alt={alt} />
          ) : (
            <>
              <Play />
              {file.name || "Play video"}
            </>
          ))}
      </button>
      {active && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open) select(undefined);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="media-shade" />
            <Dialog.Content
              className="media-viewer"
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                (event.currentTarget as HTMLElement).focus();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                trigger.current?.focus({ preventScroll: true });
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") event.stopPropagation();
                if (
                  event.target instanceof HTMLVideoElement ||
                  event.altKey ||
                  event.metaKey ||
                  event.ctrlKey
                )
                  return;
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  event.currentTarget.focus();
                  move(event.key === "ArrowLeft" ? -1 : 1);
                }
              }}
            >
              <div className="media-bar">
                <Dialog.Title>
                  <bdi>{name}</bdi>
                </Dialog.Title>
                <MediaActions key={index} file={active} />
                <Dialog.Close aria-label="Close preview">
                  <X />
                </Dialog.Close>
              </div>
              {items.length > 1 && (
                <div className="media-bar media-nav">
                  <button aria-disabled={!index} aria-label="Previous" onClick={() => move(-1)}>
                    <ChevronLeft />
                  </button>
                  <span aria-live="polite">
                    {index + 1} / {items.length}
                  </span>
                  <button
                    aria-disabled={index === items.length - 1}
                    aria-label="Next"
                    onClick={() => move(1)}
                  >
                    <ChevronRight />
                  </button>
                </div>
              )}
              {isTranscriptImage(active.mimeType) ? (
                <Picture key={index} src={mediaUrl(active)} name={name} />
              ) : (
                <Video key={index} file={active} />
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  );
}

function Video({ file }: { file: MediaFile }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <p role="alert">This device cannot play the video. Choose Save to open it elsewhere.</p>
  ) : (
    <video
      controls
      playsInline
      preload="metadata"
      src={mediaUrl(file)}
      onError={() => setFailed(true)}
    />
  );
}
