import type { Thread } from "./model";

export type ActivitySource = Pick<
  Thread,
  | "id"
  | "title"
  | "updated"
  | "busy"
  | "waiting"
  | "completedTurn"
  | "archived"
  | "sideChat"
  | "transient"
  | "organization"
>;

export type ActivityStatus = "waiting" | "running" | "finished" | "idle";

export function activityStatus(thread: ActivitySource): ActivityStatus {
  if (thread.waiting) return "waiting";
  if (thread.busy) return "running";
  return thread.completedTurn ? "finished" : "idle";
}

// Side chats, settled and snoozed conversations appear when the agent needs an answer.
export function isListed(thread: ActivitySource) {
  if (thread.archived || thread.transient) return false;
  if (thread.waiting) return true;
  return (
    !thread.sideChat && !["settled", "snoozed"].includes(thread.organization?.type ?? "active")
  );
}

// Counts whole characters, so an emoji is never cut in half.
export function shorten(text: string, limit: number) {
  const chars = Array.from(text.slice(0, 2 * (limit + 1)));
  return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : text;
}

export const activityTitle = ({ title }: ActivitySource) => shorten(title, 80) || "New thread";

function listed<T extends ActivitySource>(threads: Record<string, T>) {
  return Object.values(threads).filter(isListed);
}

function counts(threads: ActivitySource[]) {
  const total = { waiting: 0, running: 0, finished: 0, idle: 0 };
  for (const thread of threads) total[activityStatus(thread)]++;
  return { running: total.running, waiting: total.waiting, completed: total.finished };
}

export function activityCounts(threads: Record<string, ActivitySource>) {
  return counts(listed(threads));
}

export function activity<T extends ActivitySource>(threads: Record<string, T>) {
  const recent = listed(threads);
  recent.sort(
    (a, b) =>
      Number(!!b.waiting) - Number(!!a.waiting) ||
      Number(!!b.busy) - Number(!!a.busy) ||
      b.updated - a.updated ||
      a.id.localeCompare(b.id),
  );
  return { ...counts(recent), recent };
}

// Filter only the activity feed. The conversation store keeps every draft,
// selection and independent thread snooze when the project is hidden.
export function projectActivity<T extends { workspace: string; waiting?: boolean }>(
  threads: Record<string, T>,
  folders?: import("@tuki/protocol").ProjectFolder[],
  snoozes?: Record<string, import("@tuki/protocol").ProjectSnooze>,
) {
  if (!snoozes || !Object.keys(snoozes).length || !folders) return threads;
  const sleeping = new Set(
    folders.filter((f) => f.id && snoozes[f.id]?.type === "snoozed").map((f) => f.root),
  );
  if (!sleeping.size) return threads;
  return Object.fromEntries(
    Object.entries(threads).filter(([, t]) => t.waiting || !sleeping.has(t.workspace)),
  );
}
