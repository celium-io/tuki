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

export class CommandGroups extends Map<
  number,
  { position: number; count: number; label?: string }
> {
  // Both indices point to each other. Keep the earlier row mounted in either arrival order.
  readonly routes = new Map<number, string>();
  readonly linked = new Map<number, number>();
}

function routed(entry: Entry) {
  return entry.type === "activity" && entry.id.startsWith("message:");
}

function workKey(entry: Entry) {
  if (entry.type === "subagent") return JSON.stringify(["child", entry.sessionId, entry.title]);
  if (entry.type === "activity" && routed(entry)) return JSON.stringify(["message", entry.title]);
  if (entry.type === "tool" && entry.status === "completed") return entry.kind;
  if (entry.type === "handoff") return "handoff";
  if (entry.type !== "work") return;
  return JSON.stringify([
    entry.owner,
    entry.kind,
    entry.id,
    entry.terminalId,
    entry.toolKind,
    entry.hasDiff,
  ]);
}

export function completedPosition(entry: Entry) {
  if (entry.type === "tool" && entry.status === "completed") return entry.position;
  // A linked terminal owns its own visible row and may still be running.
  if (
    entry.type === "work" &&
    entry.kind === "tool" &&
    entry.status === "completed" &&
    !entry.terminalId &&
    !entry.declinedPlan
  )
    return entry.position;
}

function isEdit(entry: Entry) {
  if (entry.type === "work" && entry.hasDiff) return true;
  const kind =
    entry.type === "tool" ? entry.kind : entry.type === "work" ? entry.toolKind : undefined;
  return kind === "edit" || kind === "delete" || kind === "move";
}

// Runs start at a window index. Expansion follows the original position across prepends.
export function groupCommands(entries: readonly Entry[]): CommandGroups {
  const groups = new CommandGroups();
  const names = new Map<string, string>();
  let routedRows: number[] = [];
  // Resolve after each session so late titles work without crossing handoffs.
  function resolveRoutes() {
    for (const i of routedRows) {
      const row = entries[i]!;
      if (row.type !== "activity") continue;
      const [from, to] = row.title.split(" → ").map((part) => names.get(part.split(" / ")[0]!));
      groups.routes.set(
        i,
        from && to ? from + " → " + to : from ? "From " + from : to ? "To " + to : "Agent message",
      );
    }
    routedRows = [];
    names.clear();
  }
  const terminals = new Map<string, number>();
  const tools = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    if (entry.type === "subagent" && entry.title) names.set(entry.sessionId, entry.title);
    if (routed(entry)) routedRows.push(index);
    if (entry.type === "handoff") {
      resolveRoutes();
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
  resolveRoutes();
  for (let i = 0; i < entries.length;) {
    const start = i;
    if (groups.routes.has(start)) {
      while (groups.routes.has(i)) i++;
      if (i - start > 1)
        groups.set(start, {
          position: entries[start]!.position,
          count: i - start,
          label: i - start + " agent messages",
        });
      continue;
    }
    const first = entries[i++]!;
    const position = completedPosition(first);
    if (position === undefined) continue;
    while (i < entries.length) {
      const next = entries[i]!;
      if (completedPosition(next) === undefined || next.type !== first.type) break;
      if (first.type === "work" && next.type === "work" && first.owner !== next.owner) break;
      i++;
    }
    if (i - start > 1) {
      const count = i - start;
      const edits = entries.slice(start, i).filter(isEdit).length;
      const runs = count - edits;
      groups.set(
        start,
        edits
          ? {
              position,
              count,
              label: [
                runs ? runs + (runs === 1 ? " command" : " commands") : "",
                edits + (edits === 1 ? " file edit" : " file edits"),
              ]
                .filter(Boolean)
                .join(" · "),
            }
          : { position, count },
      );
    }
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
