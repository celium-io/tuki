import type { ChatView } from "../platform/view";
import type { Conversation } from "./state";
import { groupCommands, patchEntries } from "./transcript.ts";

export function patchChat(
  previous: Conversation | undefined,
  { chat, outbox, entries, activity }: ChatView,
  sessionId?: string,
): Conversation | undefined {
  const groups = previous?.commandGroups;
  const ownerChanged = groups && groups.sessionId !== sessionId;
  if (!chat && !outbox && !entries && !activity && !ownerChanged) return previous;
  const state = chat ?? previous;
  const files = outbox ?? previous;
  if (!state || !files) return;
  const patch = entries && patchEntries(previous, entries);
  const rows = patch?.entries ?? previous?.entries ?? [];
  return {
    ...state,
    activity: activity ?? previous?.activity,
    toolRevision:
      (previous?.toolRevision ?? 0) +
      (entries?.changed.some(
        ([, entry]) =>
          (entry.type === "tool" || (entry.type === "work" && entry.kind === "tool")) &&
          ["completed", "failed", "cancelled"].includes(entry.status),
      )
        ? 1
        : 0),
    images: files.images,
    queue: files.queue,
    queueRevision: files.queueRevision,
    stash: files.stash,
    entries: rows,
    commandGroups: patch?.regroup || ownerChanged ? groupCommands(rows, sessionId) : groups,
    historyStart: patch ? patch.historyStart : previous?.historyStart,
    historyLater: entries ? entries.later : previous?.historyLater,
  };
}
