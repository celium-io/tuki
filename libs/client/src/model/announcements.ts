import type { ThreadAlert } from "@tuki/protocol";
import type { ChatView } from "../platform/view";
import type { Conversation } from "./state";
import { entryAt } from "./transcript.ts";
import { progressText } from "./state.ts";

export function statusText(chat: Conversation) {
  return progressText(chat) ?? (chat.status === "starting" && !chat.preparing ? "Connecting…" : "");
}

// Work from changed rows for live progress. A streamed message can be revised
// even after a tool starts, so only speak it at a successful turn boundary.
export function announcement(
  previous: Conversation | undefined,
  chat: Conversation,
  part: ChatView,
  events: ThreadAlert[] | undefined,
  level?: string | null,
) {
  if (!previous || previous.importing || chat.importing) return;
  const lines: string[] = [];
  const status = statusText(chat);
  const endings =
    events?.filter(
      (e) => e.threadId === part.selected && (e.kind === "completed" || e.kind === "failure"),
    ) ?? [];
  if (level === "all" && part.entries) {
    const offset = (part.entries.start ?? 0) - (previous.historyStart ?? 0);
    for (const [index, entry] of part.entries.changed) {
      if (index + offset < 0) continue;
      const old = previous.entries[index + offset];
      if (
        (entry.type === "tool" || (entry.type === "work" && entry.kind === "tool")) &&
        ["completed", "failed", "cancelled"].includes(entry.status) &&
        !(old && (old.type === "tool" || old.type === "work") && old.status === entry.status)
      )
        lines.push("Tool " + entry.status + ". " + entry.title);
      if (
        entry.type === "activity" &&
        entry.title &&
        !(old?.type === "activity" && old.title === entry.title)
      )
        lines.push(entry.title);
    }
  }
  for (const ended of endings) {
    if (ended.kind === "completed") {
      if (level === "messages" || level === "all") {
        const messages = [];
        const last =
          ended.lastPosition === undefined ? undefined : entryAt(chat.entries, ended.lastPosition);
        for (let index = last ? chat.entries.lastIndexOf(last) : -1; index >= 0; index--) {
          const entry = chat.entries[index]!;
          if (entry.type === "user") break;
          if (entry.type === "agent" && entry.text.trim()) messages.push(entry.text);
        }
        lines.push(...messages.reverse());
      }
      lines.push("Done");
    } else lines.push("Turn failed");
  }
  if (status && status !== statusText(previous)) lines.push(status);
  if (lines.length) return { text: lines.join("\n"), outcome: endings.at(-1)?.kind };
}
