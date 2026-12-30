import type { DraftFile, WorkspaceCommand } from "@tuki/protocol";
import type { Thread } from "../model/model";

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
  revision?: number;
  afterSend?: number;
  expected?: string;
  restored?: boolean;
  draft: string;
  draftFiles?: DraftFile[];
  saving?: Promise<void>;
  echo?: Thread;
  confirmed?: boolean;
  submitted?: number;
};

export function pendingDrafts(
  send: (command: WorkspaceCommand) => Promise<unknown>,
  ready: (threadId: string) => boolean,
  report: (error: unknown) => void,
  reportSave: (threadId: string, error?: string) => void,
  thread: (threadId: string) => Thread | undefined,
  sending: (threadId: string) => boolean,
  restoreShared: (id: string, current: Thread, recovered: string[]) => void,
  previousText?: (threadId: string) => string | undefined,
) {
  const drafts = new Map<string, Edit>();
  const saving = new Map<string, Edit>();
  // Only this viewer's writes can need a recovery copy after a rejected Send.
  const savedRevisions = new Map<string, number>();
  let pairing: string | undefined;
  let recovered: string[] = [];
  function keepCopy(value: string) {
    if (value.trim() && !recovered.includes(value)) recovered = [...recovered, value];
    persist();
    return recovered;
  }
  function recover(id: string) {
    const edit = drafts.get(id);
    if (!edit) return;
    drafts.delete(id);
    keepCopy(edit.draft);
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
      const edits = Array.from(
        drafts,
        ([id, { draft, draftFiles, base, revision, afterSend, submitted, expected }]) => ({
          id,
          draft,
          draftFiles,
          revision,
          afterSend,
          base,
          submitted,
          expected,
        }),
      );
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
            draftFiles: Array.isArray(edit.draftFiles)
              ? edit.draftFiles.filter(
                  (file: DraftFile) =>
                    typeof file?.id === "string" && Number.isSafeInteger(file.at),
                )
              : undefined,
            revision: Number.isSafeInteger(edit.revision) ? edit.revision : undefined,
            afterSend: Number.isSafeInteger(edit.afterSend) ? edit.afterSend : undefined,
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
  // A save publishes the authoritative thread before its reply. Keep a
  // successor local until that reply confirms which viewer wrote the patch.
  function reconcile(id: string, current: Thread) {
    if (savedRevisions.get(id) !== current.draftRevision) savedRevisions.delete(id);
    const edit = drafts.get(id);
    if (!edit) return;
    const revision = current.draftRevision;
    const base = edit.submitted ?? edit.base;
    if (base !== undefined && base !== current.draftGeneration) {
      // A new composer may have opened while Send was in flight. Only an
      // untouched, empty successor can accept typing from that interval.
      if (
        edit.afterSend !== undefined &&
        current.draftGeneration === (base + 1) >>> 0 &&
        current.draft === "" &&
        edit.revision !== undefined &&
        revision === edit.afterSend
      ) {
        // A rejection may already have released a write against the old
        // generation. Its reply must not acknowledge this successor.
        drafts.set(id, {
          draft: edit.draft,
          draftFiles: edit.draftFiles,
          base: current.draftGeneration,
          revision,
          expected: "",
        });
        persist();
        // If both replies preceded the view, neither request is left to
        // flush this edit. Let apply finish reconciling the file positions.
        if (ready(id) && !sending(id) && !saving.has(id)) queueMicrotask(flush);
      } else recover(id);
      return;
    }
    if (edit.revision !== revision || edit.revision === undefined) {
      const active = saving.get(id);
      if (
        active &&
        active.revision !== undefined &&
        revision === (active.revision + 1) >>> 0 &&
        current.draft === active.draft
      ) {
        // A second viewer can type the same text. Only the reply proves
        // whether this was our write, so keep the unmodified patch until then.
        active.echo = current;
        return;
      }
      if (current.draft === edit.draft) remove(id);
      else recover(id);
      return;
    }
    // An unchanged revision can still have a pending edit with identical
    // text and new inline file positions. Reconcile those files by ID.
    if (previousText && edit.restored && current.draft !== edit.expected) {
      if (current.draft === edit.draft) remove(id);
      else recover(id);
    }
  }

  function flush() {
    clearTimeout(timer);
    for (const [id, edit] of drafts) {
      if (!ready(id) || saving.has(id) || (sending(id) && edit.afterSend !== undefined)) continue;
      if (edit.revision === undefined) {
        reportSave(id, "Update the Tuki host before saving this draft. Keep this window open.");
        continue;
      }
      const revision = edit.revision;
      saving.set(id, edit);
      edit.saving = send({
        type: "thread",
        threadId: id,
        action: {
          type: "setDraft",
          draft: edit.draft,
          draftFiles: edit.draftFiles,
          draftGeneration: edit.submitted ?? edit.base,
          draftRevision: revision,
        },
      })
        .then(() => {
          const next = drafts.get(id);
          if (next === edit) {
            edit.confirmed = true;
            savedRevisions.set(id, (revision + 1) >>> 0);
            remove(id);
            reportSave(id);
          } else if (next && next.revision === revision && next.base === edit.base) {
            next.revision = (revision + 1) >>> 0;
            next.expected = edit.draft;
            persist();
          }
        })
        .catch((error) => {
          const next = drafts.get(id);
          if (!ready(id) || !next) return;
          if (edit.echo && next.revision === revision && next.base === edit.base) {
            if (next.draft === edit.echo.draft) remove(id);
            else recover(id);
            restoreShared(id, edit.echo, recovered);
          } else if (next === edit) {
            reportSave(id, error instanceof Error ? error.message : String(error));
          }
        })
        .finally(() => {
          edit.echo = undefined;
          edit.saving = undefined;
          saving.delete(id);
          if (drafts.has(id) && drafts.get(id) !== edit && ready(id)) flush();
        });
    }
  }
  async function syncDrafts() {
    flush();
    // A backup or restart includes the edit queued behind each active write
    // when it began. Later typing must not extend the wait indefinitely.
    await Promise.all(
      [...saving].map(async ([id, active]) => {
        const queued = drafts.has(id) && drafts.get(id) !== active;
        await active.saving;
        if (queued) await saving.get(id)?.saving;
      }),
    );
  }
  function setDraft(
    threadId: string,
    draft: string,
    draftFiles?: DraftFile[],
    source = thread(threadId),
  ) {
    const previous = drafts.get(threadId);
    const base = previous ? previous.base : source?.draftGeneration;
    const revision = previous ? previous.revision : source?.draftRevision;
    const expected = previous ? previous.expected : previousText?.(threadId);
    const afterSend =
      previous?.afterSend ??
      (sending(threadId) && revision !== undefined
        ? (revision + (previous?.submitted === undefined ? 1 : 2)) >>> 0
        : undefined);
    drafts.set(threadId, { draft, draftFiles, base, revision, expected, afterSend });
    persist();
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  }
  function discardDrafts() {
    clearTimeout(timer);
    drafts.clear();
    savedRevisions.clear();
    recovered = [];
    persist();
    pairing = undefined;
  }
  return {
    drafts,
    saving,
    savedRevisions,
    reconcile,
    recover,
    keepCopy,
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
