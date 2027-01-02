import type { Thread } from "./model";

type Summary = Pick<Thread, "id" | "sideChat" | "parentId" | "workspace" | "archived" | "updated">;

export function sideChatParent<T extends Summary>(threads: Record<string, T>, chat: T | undefined) {
  if (!chat?.sideChat || chat.archived || !chat.parentId) return;
  const parent = threads[chat.parentId];
  if (parent && !parent.sideChat && !parent.archived && parent.workspace === chat.workspace)
    return parent;
}

// A subthread or a delegated task can have the same parent. Only side chats
// belong to the parent's disclosure and follow it across sidebar sections.
export function sideChatsByParent<T extends Summary>(threads: Record<string, T>) {
  const groups = new Map<string, T[]>();
  for (const chat of Object.values(threads)) {
    const parent = sideChatParent(threads, chat);
    if (!parent) continue;
    const children = groups.get(parent.id);
    if (children) children.push(chat);
    else groups.set(parent.id, [chat]);
  }
  for (const children of groups.values()) children.sort((a, b) => b.updated - a.updated);
  return groups;
}
