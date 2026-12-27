import { useDiscard } from "../host/editorDrafts";
import { useEffect, useState } from "react";
import type { ThreadImpact } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats } from "../chat/state";
import * as Dialog from "@radix-ui/react-dialog";
import { basename, type Thread } from "../chat/history";
import { useChatActions } from "../chat/store";

export interface Selection {
  type: "rename" | "delete" | "archive";
  thread: Thread;
}
export function ThreadDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { deleteThread, renameThread, setArchived } = useChatActions();
  const { type, thread } = selection;
  const deleting = type === "delete";
  const renaming = type === "rename";
  const host = useHost();
  const revision = useChats((s) => s.taskGraphRevision);
  const current = useChats((s) => s.threads[thread.id]);
  const changed =
    !current ||
    current.title !== thread.title ||
    current.draft !== thread.draft ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.archived !== thread.archived;
  const children = useChats((s) =>
    Object.values(s.threads)
      .filter((t) => t.parentId === thread.id)
      .map((t) => t.id)
      .join(","),
  );
  const [title, setTitle] = useState(thread.title);
  const guard = useDiscard(renaming && title !== thread.title);
  const [impact, setImpact] = useState<ThreadImpact>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (renaming) return;
    let live = true;
    setImpact(undefined);
    setError(false);
    void host.platform.remote
      .request<ThreadImpact>({ type: "threadImpact", threadId: thread.id })
      .then(
        (result) => {
          if (live) setImpact(result);
        },
        () => {
          if (live) setError(true);
        },
      );
    return () => {
      live = false;
    };
  }, [host, thread.id, renaming, revision, children]);
  const blocked = renaming
    ? !title.trim()
    : !impact ||
      changed ||
      current.busy ||
      (deleting && (impact.unfinished > 0 || impact.remoteTasks > 0));
  const label = deleting ? "Delete" : renaming ? "Save" : "Archive";
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{renaming ? "Rename thread" : label + " this thread?"}</Dialog.Title>
          <Dialog.Description>
            {renaming ? (
              basename(thread.workspace)
            ) : deleting ? (
              <>
                Permanently delete “{thread.title}”, its drafts, side chats, saved visuals and local
                usage records? Project files stay intact.
              </>
            ) : (
              <>Move “{thread.title}” and its side chats to Archived? You can restore them later.</>
            )}
          </Dialog.Description>
          {!renaming &&
            (changed ? (
              <p role="alert">This thread changed. Close and review it again.</p>
            ) : error ? (
              <p role="alert">Couldn’t check this thread. Close and try again.</p>
            ) : !impact ? (
              <p role="status">Checking tasks and files…</p>
            ) : (
              <>
                {impact.tasks > 0 && (
                  <p>
                    {impact.tasks} {impact.tasks === 1 ? "task" : "tasks"} · {impact.unfinished}{" "}
                    unfinished.{" "}
                    {deleting
                      ? impact.unfinished
                        ? "Complete or cancel unfinished tasks before deleting. Restore archived threads to edit tasks."
                        : "Their board entries will be removed."
                      : "Unfinished tasks stay on the board. Restore the thread to see finished tasks or make changes."}
                  </p>
                )}
                {impact.remoteTasks > 0 && (
                  <p>
                    Tuki is tracking {impact.remoteTasks} remote{" "}
                    {impact.remoteTasks === 1 ? "task" : "tasks"}.{" "}
                    {deleting
                      ? "Wait for remote work to finish before deleting this thread."
                      : "Archiving leaves remote work running."}
                  </p>
                )}
                {impact.subthreads > 0 && (
                  <p>
                    {deleting ? (
                      <>
                        {impact.subthreads}{" "}
                        {impact.subthreads === 1 ? "subthread stays" : "subthreads stay"} available
                        separately.
                      </>
                    ) : (
                      "Finished subthreads move with this thread. Running threads, drafts and requests for your attention stay where they are."
                    )}
                  </p>
                )}
                {impact.checkout && (
                  <p>
                    The worktree checkout stays on disk.{" "}
                    {impact.checkout.dirty === null
                      ? "Couldn’t check for local changes."
                      : impact.checkout.dirty
                        ? "It contains uncommitted changes or local files."
                        : "It has no uncommitted changes."}
                  </p>
                )}
              </>
            ))}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (blocked) return;
              if (deleting) void deleteThread(thread);
              else if (!renaming) void setArchived(thread, true);
              else if (title.trim()) renameThread(thread.id, title.trim());
              close();
            }}
          >
            {renaming && (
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
              <button type="submit" className="primary-btn" disabled={blocked}>
                {label}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
