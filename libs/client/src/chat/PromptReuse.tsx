import * as Dialog from "@radix-ui/react-dialog";
import { useImperativeHandle, useState } from "react";
import { flushSync } from "react-dom";
import { useHost } from "../host/host";
import { sameDraft } from "./dictationReview";
import type { Thread, UserPrompt } from "./history";
import { useChats, type Conversation } from "./store";
import type { usePromptEditor } from "./usePromptEditor";

export type ReplacePrompt = React.Ref<(value: string | UserPrompt) => void>;

export function PromptReuse({
  ref,
  thread,
  chat,
  editor,
  inputId,
  reading,
}: {
  ref?: ReplacePrompt;
  thread: Thread;
  chat: Conversation;
  editor: ReturnType<typeof usePromptEditor>;
  inputId: string;
  reading: boolean;
}) {
  const host = useHost();
  const offline = useChats((state) => state.disconnected);
  const { id, draft } = thread;
  const { images } = chat;
  const [reuse, reviewReuse] = useState<{
    entry: UserPrompt;
    thread: Thread;
    files: typeof images;
  }>();
  useImperativeHandle(ref, () => (value) => {
    if (typeof value === "string") return editor.replace(value);
    if (!images.length && !value.images?.length && !reading) return editor.replace(value.text);
    reviewReuse({ entry: value, thread, files: images });
  });
  if (!reuse) return null;
  const { entry, files } = reuse;
  const changed =
    !sameDraft(thread, reuse.thread) ||
    reuse.thread.provider !== thread.provider ||
    files.length !== images.length ||
    files.some((file, i) => file.id !== images[i]?.id) ||
    !chat.entries.includes(entry);
  const blocked = changed || offline || reading;
  async function replaceReviewedText() {
    if (blocked) return;
    // Release modal focus before the server update restores native selection.
    flushSync(() => reviewReuse(undefined));
    if (draft === entry.text) return;
    const cancel = editor.expectReplacement(entry.text);
    try {
      await host.platform.remote.syncDraft(id);
      await host.platform.remote.request({
        type: "thread",
        threadId: id,
        handoffPosition: thread.handoffPosition,
        action: {
          type: "setDraft",
          draft: entry.text,
          draftGeneration: thread.draftGeneration,
          reviewed: {
            draft,
            provider: thread.provider,
            files: thread.draftFiles ?? [],
            attachmentIds: images.map((file) => file.id),
          },
        },
      });
    } catch (error) {
      cancel();
      host.report(error);
    }
  }
  return (
    <Dialog.Root open onOpenChange={() => reviewReuse(undefined)}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog settle-dialog"
          onKeyDown={(e) => e.stopPropagation()}
          onCloseAutoFocus={(event) => {
            if (document.activeElement?.id === inputId) event.preventDefault();
          }}
        >
          <Dialog.Title>Reuse prompt text?</Dialog.Title>
          <Dialog.Description>
            Replace the draft text without sending a message. You can undo this edit.
          </Dialog.Description>
          {!!entry.images?.length && (
            <p>
              Original files won’t be added
              <br />
              <strong dir="auto">
                {entry.images.map((file) => file.name || file.mimeType).join(", ")}
              </strong>
            </p>
          )}
          {!!files.length && (
            <p>
              These files will stay attached
              <br />
              <strong dir="auto">
                {[
                  ...editor.projection.labels.map((label) => label.name),
                  ...editor.unplaced.map((file) => file.name || file.mimeType),
                ].join(", ")}
              </strong>
            </p>
          )}
          {changed && <p role="alert">The conversation changed. Review the draft and try again.</p>}
          {reading && <p role="status">Wait for files to finish attaching.</p>}
          <div className="row">
            <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
            <button className="primary-btn" disabled={blocked} onClick={replaceReviewedText}>
              {files.length ? "Replace text and keep files" : "Reuse text only"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
