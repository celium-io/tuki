import type { AppRow, AppRowKey, AppView, AppRows } from "@tuki/protocol";
import { formatAmount } from "./values.ts";

export type Picked = AppRowKey & {
  label: string;
  view: string;
  published: number;
  stale?: boolean;
};

export function rowNumber(id: string) {
  return "Row #" + id.slice(0, 8);
}

// Use only fields projected by this view. Keep the row reference even for identical values.
export function recordLabel(view: AppView, row: Pick<AppRow, "fields">) {
  const parts: string[] = [];
  for (const { id, label, kind } of view.fields) {
    if (!Object.hasOwn(row.fields, id)) continue;
    const value = row.fields[id];
    if (kind.type === "text" && typeof value === "string" && value.trim()) {
      const text = value.trim().replace(/\s+/g, " ");
      parts.push(
        (parts.length ? label + " " : "") + (text.length > 40 ? text.slice(0, 39) + "…" : text),
      );
    } else if (kind.type === "money" && typeof value === "number") {
      parts.push(kind.currency + " " + formatAmount(value));
    } else if (kind.type === "integer" && typeof value === "number") {
      parts.push(label + " " + value);
    }
    if (parts.length === 3) break;
  }
  return parts.join(" · ");
}

export function markChanged(
  picked: Picked[],
  page: AppRows,
  after: AppRowKey | undefined,
  trash: boolean,
) {
  if (!picked.length) return picked;
  const revisions = new Map(page.items.map((row) => [row.id, row.revision]));
  let changed = false;
  const next = picked.map((item) => {
    if (item.stale) return item;
    const revision = revisions.get(item.id);
    // Record pages are ordered by ID. Absence outside this page says nothing.
    const covered = (!after || item.id > after.id) && (!page.next || item.id <= page.next.id);
    if (trash ? revision === undefined : revision === item.revision || !covered) return item;
    changed = true;
    return { ...item, stale: true };
  });
  return changed ? next : picked;
}
