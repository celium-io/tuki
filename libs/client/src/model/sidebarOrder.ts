import type { Thread } from "./model";

// Keep unrelated rows in place, including the phone's separate attention tiers.
export function orderPins(rows: Thread[], scope: (thread: Thread) => string) {
  const slots = new Map<string, number[]>();
  rows.forEach((thread, index) => {
    if (!thread.pinned || thread.pinRank == null) return;
    const key = scope(thread);
    const indices = slots.get(key) ?? [];
    indices.push(index);
    slots.set(key, indices);
  });
  for (const indices of slots.values()) {
    const ordered = indices
      .map((index) => rows[index]!)
      .sort((a, b) => a.pinRank! - b.pinRank! || (a.id < b.id ? -1 : 1));
    indices.forEach((index, i) => {
      rows[index] = ordered[i]!;
    });
  }
}
