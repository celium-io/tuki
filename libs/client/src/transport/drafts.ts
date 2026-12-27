import type { DraftFile, WorkspaceCommand } from "@tuki/protocol";

export function pendingDrafts(
  send: (command: WorkspaceCommand) => Promise<void>,
  ready: (threadId: string) => boolean,
  report: (threadId: string, error?: string) => void,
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
    for (const [threadId, edit] of drafts) {
      if (edit.saving || !ready(threadId)) continue;
      edit.saving = send({
        type: "thread",
        threadId,
        action: { type: "setDraft", draft: edit.draft, draftFiles: edit.draftFiles },
      })
        .then(() => {
          if (drafts.get(threadId) !== edit) return;
          drafts.delete(threadId);
          report(threadId);
        })
        .catch((error) => {
          edit.saving = undefined;
          // A newer edit, or a discarded composer, no longer needs this save.
          if (ready(threadId) && drafts.get(threadId) === edit)
            report(threadId, error instanceof Error ? error.message : String(error));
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
