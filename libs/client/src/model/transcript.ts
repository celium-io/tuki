import type { EntryPatch } from "@tuki/protocol";
import type { Entry } from "./model";

// A phone can load an earlier page while review is open. Positions stay
// ordered but need not be contiguous after a rewind.
export function entryAt(entries: Entry[], position: number) {
  let start = 0;
  let end = entries.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const entry = entries[middle]!;
    if (entry.position === position) return entry;
    if (entry.position < position) start = middle + 1;
    else end = middle;
  }
}

export class CommandGroups extends Map<number, { position: number; count: number }> {
  // Both indices point to each other. Keep the earlier row mounted in either arrival order.
  readonly linked = new Map<number, number>();
}

function workKey(entry: Entry) {
  if (entry.type === "handoff") return "handoff";
  if (entry.type !== "work") return;
  return JSON.stringify([entry.owner, entry.kind, entry.id, entry.terminalId]);
}

export function completedPosition(entry: Entry) {
  return entry.type === "tool" && entry.status === "completed" ? entry.position : undefined;
}

// Runs start at a window index. Expansion follows the original position across prepends.
export function groupCommands(entries: readonly Entry[]): CommandGroups {
  const groups = new CommandGroups();
  const terminals = new Map<string, number>();
  const tools = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    if (entry.type === "handoff") {
      terminals.clear();
      tools.clear();
    }
    if (entry.type !== "work") continue;
    const terminal = entry.kind === "terminal";
    const id = terminal ? entry.id : entry.terminalId;
    if (!id) continue;
    const key = JSON.stringify([entry.owner, id]);
    const other = (terminal ? tools : terminals).get(key);
    if (other !== undefined && !groups.linked.has(other)) {
      groups.linked.set(index, other);
      groups.linked.set(other, index);
    }
    (terminal ? terminals : tools).set(key, index);
  }
  for (let i = 0; i < entries.length;) {
    const start = i;
    const position = completedPosition(entries[i++]!);
    if (position === undefined) continue;
    while (i < entries.length && completedPosition(entries[i]!) !== undefined) i++;
    if (i - start > 1) groups.set(start, { position, count: i - start });
  }
  return groups;
}

// Indices in each patch refer to the new window. Keep unchanged message
// identities when earlier history is inserted ahead of the visible rows.
export function patchEntries(
  previous: { entries: Entry[]; historyStart?: number } | undefined,
  patch: EntryPatch<Entry>,
) {
  const data = previous?.entries ?? [];
  const historyStart = patch.start ?? 0;
  const added = (previous?.historyStart ?? 0) - historyStart;
  const entries = data.slice(Math.max(0, -added));
  entries.length = patch.length;
  if (added > 0) entries.copyWithin(added, 0);
  let regroup = added !== 0 || patch.length !== data.length;
  for (const [index, entry] of patch.changed) {
    regroup ||= completedPosition(data[index]!) !== completedPosition(entry);
    regroup ||= workKey(data[index]!) !== workKey(entry);
    entries[index] = entry;
  }
  return { entries, historyStart, regroup };
}
