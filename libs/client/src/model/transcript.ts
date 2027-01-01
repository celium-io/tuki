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

// The exclusive end is a transcript index. One visible command can span two entries.
export class CommandGroups extends Map<number, { position: number; end: number; label: string }> {
  // Both indices point to each other. Keep the earlier row mounted in either arrival order.
  readonly routes = new Map<number, string>();
  readonly linked = new Map<number, number>();

  visibleIndex(index: number) {
    return Math.min(index, this.linked.get(index) ?? index);
  }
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

function completed(entry: Entry) {
  if (entry.type === "tool" && entry.status === "completed") return entry;
  if (entry.type !== "work" || entry.declinedPlan || entry.cancellable) return;
  if (entry.kind === "terminal" && entry.status === "Exit code 0") return entry;
  if (entry.kind === "tool" && entry.status === "completed") return entry;
}

function commandKind(entry: Entry, linked?: Entry) {
  const row = completed(entry);
  if (!row) return;
  if (linked && !completed(linked)) return;
  if (!linked && row.type === "work" && row.terminalId) {
    // Its terminal may still be running outside the loaded history window.
    return;
  }
  const tool = linked?.type === "work" && linked.kind === "tool" ? linked : row;
  const kind = tool.type === "tool" ? tool.kind : tool.toolKind;
  if ((tool.type === "work" && tool.hasDiff) || kind === "delete" || kind === "move") return "edit";
  return kind ?? "other";
}

function summary(reads: number, searches: number, runs: number, edits: number) {
  if (!reads && !searches && !edits) return `Ran ${runs} commands`;
  return [
    reads && (reads === 1 ? "1 read" : reads + " reads"),
    searches && (searches === 1 ? "1 search" : searches + " searches"),
    runs && (runs === 1 ? "1 command" : runs + " commands"),
    edits && (edits === 1 ? "1 file edit" : edits + " file edits"),
  ]
    .filter(Boolean)
    .join(" · ");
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
          end: i,
          label: i - start + " agent messages",
        });
      continue;
    }
    const first = entries[i]!;
    if ((first.type !== "tool" && first.type !== "work") || groups.visibleIndex(i) !== i) {
      i++;
      continue;
    }
    let reads = 0,
      searches = 0,
      runs = 0,
      edits = 0;
    while (i < entries.length) {
      const pair = groups.linked.get(i);
      if (pair !== undefined && pair < i) {
        i++;
        continue;
      }
      const next = entries[i]!;
      if (next.type !== first.type) break;
      if (first.type === "work" && next.type === "work" && first.owner !== next.owner) break;
      const kind = commandKind(next, pair === undefined ? undefined : entries[pair]);
      if (kind === undefined) break;
      if (kind === "edit") edits++;
      else if (kind === "read") reads++;
      else if (kind === "search") searches++;
      else runs++;
      i++;
    }
    if (i === start) i++;
    if (reads + searches + runs + edits > 1)
      groups.set(start, {
        position: first.position,
        end: i,
        label: summary(reads, searches, runs, edits),
      });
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
    regroup ||= completed(data[index]!)?.position !== completed(entry)?.position;
    regroup ||= workKey(data[index]!) !== workKey(entry);
    entries[index] = entry;
  }
  return { entries, historyStart, regroup };
}
