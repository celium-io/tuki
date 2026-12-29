import type { DraftFile, WorkspaceCommand } from "@tuki/protocol";

const storageKey = "tuki.unsavedDrafts";

export function clearPhoneDrafts() {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // Pairing cleanup must work even with storage disabled.
  }
}

type Edit = {
  base?: number;
  expected?: string;
  restored?: boolean;
  draft: string;
  draftFiles?: DraftFile[];
  saving?: Promise<void>;
  submitted?: number;
};

export function pendingDrafts(
  send: (command: WorkspaceCommand) => Promise<unknown>,
  ready: (threadId: string) => boolean,
  report: (error: unknown) => void,
  reportSave: (threadId: string, error?: string) => void,
  generation: (threadId: string) => number | undefined,
  previousText?: (threadId: string) => string | undefined,
) {
  const drafts = new Map<string, Edit>();
  let pairing: string | undefined;
  let recovered: string[] = [];
  function recover(id: string) {
    const value = drafts.get(id)?.draft;
    if (value?.trim() && !recovered.includes(value)) recovered = [...recovered, value];
    remove(id);
  }
  function dismissRecovered(value: string) {
    recovered = recovered.filter((text) => text !== value);
    persist();
    return recovered;
  }
  // Keep unsynced text in this window through a renderer reload. Restore only
  // after the desktop handshake or matching phone grant. Never store commands or credentials.
  function persist() {
    if (!pairing) return;
    if (!drafts.size && !recovered.length) return clearPhoneDrafts();
    try {
      const edits = Array.from(drafts, ([id, { draft, base, submitted, expected }]) => ({
        id,
        draft,
        base,
        submitted,
        expected,
      }));
      sessionStorage.setItem(storageKey, JSON.stringify({ pairing, edits, recovered }));
    } catch {
      clearPhoneDrafts();
      report("Keep this tab open. Your device could not save unsynced text.");
    }
  }
  function restore(id: string) {
    pairing = id;
    try {
      const value = sessionStorage.getItem(storageKey);
      if (!value) return;
      const saved = JSON.parse(value);
      if (saved.pairing !== id || !Array.isArray(saved.edits)) return clearPhoneDrafts();
      if (Array.isArray(saved.recovered))
        recovered = saved.recovered.filter((value: unknown) => typeof value === "string");
      for (const edit of saved.edits) {
        if (
          typeof edit?.id === "string" &&
          typeof edit.draft === "string" &&
          (edit.base === undefined || Number.isSafeInteger(edit.base)) &&
          (edit.submitted === undefined || Number.isSafeInteger(edit.submitted))
        )
          drafts.set(edit.id, {
            draft: edit.draft,
            base: edit.base,
            submitted: edit.submitted,
            expected: typeof edit.expected === "string" ? edit.expected : undefined,
            restored: true,
          });
      }
    } catch {
      clearPhoneDrafts();
    }
  }
  function remove(id: string) {
    if (drafts.delete(id)) persist();
  }
  function markSubmitted(id: string, generation: number) {
    const edit = drafts.get(id);
    if (edit) {
      edit.submitted = generation;
      persist();
    }
  }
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
        action: {
          type: "setDraft",
          draft: edit.draft,
          draftFiles: edit.draftFiles,
          draftGeneration: edit.submitted ?? edit.base,
        },
      })
        .then(() => {
          if (drafts.get(threadId) !== edit) return;
          remove(threadId);
          reportSave(threadId);
        })
        .catch((error) => {
          edit.saving = undefined;
          // A newer edit, or a discarded composer, no longer needs this save.
          if (ready(threadId) && drafts.get(threadId) === edit)
            reportSave(threadId, error instanceof Error ? error.message : String(error));
        });
    }
  }
  async function syncDrafts() {
    flush();
    await Promise.all([...drafts.values()].map((edit) => edit.saving));
  }
  function setDraft(threadId: string, draft: string, draftFiles?: DraftFile[]) {
    // Typing while Send is in flight belongs to the next composer. The
    // previous generation may be consumed before this edit reaches the host.
    const previous = drafts.get(threadId);
    const base = previous
      ? previous.submitted === undefined
        ? previous.base
        : undefined
      : generation(threadId);
    const expected = previous ? previous.expected : previousText?.(threadId);
    drafts.set(threadId, { draft, draftFiles, base, expected });
    persist();
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  }
  function discardDrafts() {
    clearTimeout(timer);
    drafts.clear();
    recovered = [];
    persist();
    pairing = undefined;
  }
  return {
    drafts,
    recover,
    recovered: () => recovered,
    dismissRecovered,
    markSubmitted,
    remove,
    restore,
    flush,
    syncDrafts,
    setDraft,
    discardDrafts,
  };
}
