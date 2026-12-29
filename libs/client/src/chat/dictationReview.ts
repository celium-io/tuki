import { createStore } from "zustand";
import { perHost, type Host } from "../host/host";
import type { Thread } from "../model/model";

export type Words = { original: string; text: string };
type Review =
  | { phase: "transcribing"; cancel: () => void }
  | { phase: "failed"; message: string }
  | { phase: "review"; words: Words; error?: string }
  | { phase: "saving" };

// Only this window can recover a recording. Never put it in shared drafts,
// preferences or the list of unsynced text from other conversations.
export const dictationReviews = perHost((host: Host) => {
  const store = createStore<Record<string, Review>>(() => ({}));
  const held = new Set<string>();
  async function hold(thread: Thread) {
    await host.platform.remote.request({
      type: "thread",
      threadId: thread.id,
      handoffPosition: thread.handoffPosition,
      action: { type: "holdComposer", held: true },
    });
    held.add(thread.id);
  }
  function release(id: string) {
    const thread = host.chats.getState().threads[id];
    if (!held.delete(id) || !thread?.transient) return;
    void host.platform.remote
      .request({
        type: "thread",
        threadId: id,
        handoffPosition: thread.handoffPosition,
        action: { type: "holdComposer", held: false },
      })
      .catch(host.report);
  }
  let unsubscribe: (() => void) | undefined;
  function clear(id: string) {
    release(id);
    const next = { ...store.getState() };
    delete next[id];
    store.setState(next, true);
    if (!Object.keys(next).length) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  }
  function show(id: string, review: Review) {
    const state = host.chats.getState();
    if (!state.threads[id] && !state.hiddenThreadIds?.has(id)) return;
    store.setState({ [id]: review });
    unsubscribe ??= host.chats.subscribe(({ threads, hiddenThreadIds }, previous) => {
      if (threads === previous.threads && hiddenThreadIds === previous.hiddenThreadIds) return;
      for (const [key, item] of Object.entries(store.getState())) {
        if (threads[key] || hiddenThreadIds?.has(key)) continue;
        if (item.phase === "transcribing") item.cancel();
        else clear(key);
      }
    });
  }
  return { store, clear, show, hold, release };
});

export function sameDraft(current: Thread | undefined, expected: Thread) {
  return (
    current &&
    !current.archived &&
    current.id === expected.id &&
    current.handoffPosition === expected.handoffPosition &&
    current.draftGeneration === expected.draftGeneration &&
    current.draft === expected.draft &&
    (current.draftFiles?.length ?? 0) === (expected.draftFiles?.length ?? 0) &&
    !current.draftFiles?.some(
      (file, index) =>
        file.at !== expected.draftFiles?.[index]?.at ||
        file.id !== expected.draftFiles?.[index]?.id,
    )
  );
}
