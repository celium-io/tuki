import type { DraftFile, WorkspaceCommand } from "@tuki/protocol";

export function pendingDrafts(
  send: (command: WorkspaceCommand) => Promise<void>,
  ready: () => boolean,
  report: (error: unknown) => void,
) {
  const drafts = new Map<
    string,
    { draft: string; draftFiles?: DraftFile[]; saving?: Promise<void> }
  >();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Keep the latest edit until its own acknowledgement. A lost connection
  // may retry a draft replacement, never a prompt or another side effect.
  function flush() {
    clearTimeout(timer);
    if (!ready()) return;
    for (const [threadId, edit] of drafts) {
      if (edit.saving) continue;
      edit.saving = send({
        type: "thread",
        threadId,
        action: { type: "setDraft", draft: edit.draft, draftFiles: edit.draftFiles },
      })
        .then(() => {
          if (drafts.get(threadId) === edit) drafts.delete(threadId);
        })
        .catch((error) => {
          edit.saving = undefined;
          // A newer edit, or a discarded composer, no longer needs this save.
          if (ready() && drafts.get(threadId) === edit) report(error);
        });
    }
  }
  async function syncDrafts() {
    flush();
    await Promise.all([...drafts.values()].map((edit) => edit.saving));
  }
  function setDraft(threadId: string, draft: string, draftFiles?: DraftFile[]) {
    drafts.set(threadId, { draft, draftFiles });
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  }
  function discardDrafts() {
    clearTimeout(timer);
    drafts.clear();
  }
  return { drafts, flush, syncDrafts, setDraft, discardDrafts };
}
