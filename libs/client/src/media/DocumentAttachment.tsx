import * as Dialog from "@radix-ui/react-dialog";
import { Suspense } from "react";
import { X } from "lucide-react";
import type { PromptImage } from "@tuki/protocol";
import { recoverable } from "../host/recovery";

const Contents = recoverable(() => import("./AttachmentContents"));

export function DocumentAttachment({ file }: { file: PromptImage }) {
  if (file.stored || !["application/pdf", "text/markdown", "text/csv"].includes(file.mimeType))
    return null;
  const name = file.name || file.mimeType;
  return (
    <Dialog.Root>
      <Dialog.Trigger className="soft-btn" aria-label={"Preview " + name}>
        Preview
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="media-shade" />
        <Dialog.Content className="media-viewer attachment-preview" aria-describedby={undefined}>
          <div className="media-bar">
            <Dialog.Title>{name}</Dialog.Title>
            <Dialog.Close aria-label="Close preview">
              <X />
            </Dialog.Close>
          </div>
          <Suspense fallback={<p role="status">Opening…</p>}>
            <Contents file={file} />
          </Suspense>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
