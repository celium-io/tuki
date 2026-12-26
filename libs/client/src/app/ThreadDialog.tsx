import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { basename, type Thread } from "../chat/history";
import { useChatActions } from "../chat/store";

export interface Selection {
  type: "rename" | "delete";
  thread: Thread;
}
export function ThreadDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { deleteThread, renameThread } = useChatActions();
  const { type, thread } = selection;
  const deleting = type === "delete";
  const [title, setTitle] = useState(thread.title);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{deleting ? "Delete this thread?" : "Rename thread"}</Dialog.Title>
          <Dialog.Description>
            {deleting
              ? "This removes the conversation, saved visuals and local usage records for “" +
                thread.title +
                "” from Tuki, including its side chats. Project files stay intact."
              : basename(thread.workspace)}
          </Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (deleting) void deleteThread(thread.id);
              else if (title.trim()) renameThread(thread.id, title.trim());
              close();
            }}
          >
            {!deleting && (
              <input
                dir="auto"
                aria-label="Thread title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onFocus={(e) => e.target.select()}
                maxLength={120}
              />
            )}
            <div className="row">
              <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
              <button type="submit" className="primary-btn" disabled={!deleting && !title.trim()}>
                {deleting ? "Delete" : "Save"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
