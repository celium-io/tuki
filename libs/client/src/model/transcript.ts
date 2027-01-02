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

type Problem = "failed" | "cancelled" | "interrupted" | "exited";
export type Visibility = "everything" | "failures" | "replies";
// The exclusive end is a transcript index. One visible command can span two entries.
type Group = { position: number; end: number; label: string; problem?: Problem };

export class CommandGroups extends Map<number, Group> {
  sessionId?: string;
  // Both indices point to each other. Keep the earlier row mounted in either arrival order.
  readonly routes = new Map<number, string>();
  readonly linked = new Map<number, number>();
  readonly successful = new Set<number>();
  readonly details = new Set<number>();

  visibleIndex(index: number) {
    return Math.min(index, this.linked.get(index) ?? index);
  }
}

function routed(entry: Entry) {
  return entry.type === "activity" && entry.id.startsWith("message:");
}

function routineActivity(entry: Extract<Entry, { type: "activity" }>) {
  // Stored compaction rows may reach the viewer without their outcome.
  return entry.compactionStatus !== "failed" && !entry.id.startsWith("compact:");
}

function workKey(entry: Entry) {
  if (entry.type === "subagent")
    return JSON.stringify(["child", entry.sessionId, entry.title, entry.state, entry.cancellable]);
  if (entry.type === "activity")
    return JSON.stringify(["activity", routed(entry) ? entry.title : null, routineActivity(entry)]);
  if (entry.type === "thought" || entry.type === "plan" || entry.type === "extension")
    return entry.type;
  if (entry.type === "tool")
    return JSON.stringify(["tool", entry.position, entry.kind, outcome(entry)]);
  if (entry.type === "handoff") return "handoff";
  if (entry.type !== "work") return;
  return JSON.stringify([
    "work",
    entry.position,
    outcome(entry),
    entry.owner,
    entry.kind,
    entry.id,
    entry.terminalId,
    entry.toolKind,
    entry.hasDiff,
  ]);
}

type Command = Extract<Entry, { type: "work" | "tool" }>;

export function commandOutcome(
  status: string,
  terminal = false,
): Problem | "completed" | undefined {
  switch (status) {
    case "Exit code 0":
    case "completed":
      return "completed";
    case "failed":
    case "cancelled":
    case "interrupted":
    case "exited":
      return status;
    case "pending":
    case "running":
    case "in_progress":
    case "paused":
      return;
    default:
      if (!terminal || !status) return;
      if (/^Exit code -?\d+$/.test(status)) return "failed";
      // The host forwards the platform's signal name verbatim on terminal exit.
      return "interrupted";
  }
}

function outcome(entry: Command) {
  if (entry.type === "work" && (entry.declinedPlan || entry.cancellable)) return;
  return commandOutcome(entry.status, entry.type === "work" && entry.kind === "terminal");
}

// Count a linked tool and terminal once, preferring the more specific outcome.
const problems: Problem[] = ["failed", "cancelled", "interrupted", "exited"];

function command(row: Command, linked?: Entry) {
  const result = outcome(row);
  if (!result) return;
  const other = linked?.type === "work" ? outcome(linked) : undefined;
  if (linked && !other) return;
  if (!linked && row.type === "work" && row.terminalId) {
    // Its terminal may still be running outside the loaded history window.
    return;
  }
  const tool = linked?.type === "work" && linked.kind === "tool" ? linked : row;
  let kind = tool.type === "tool" ? tool.kind : tool.toolKind;
  if ((tool.type === "work" && tool.hasDiff) || kind === "delete" || kind === "move") kind = "edit";
  return { kind, problem: problems.find((p) => p === result || p === other) };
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
export function groupCommands(entries: readonly Entry[], sessionId?: string): CommandGroups {
  const groups = new CommandGroups();
  groups.sessionId = sessionId;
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
    if (
      entry.type === "thought" ||
      entry.type === "plan" ||
      entry.type === "extension" ||
      (entry.type === "activity" && routineActivity(entry)) ||
      (entry.type === "subagent" &&
        !entry.cancellable &&
        (entry.state === "Idle" || entry.state === "completed"))
    )
      groups.details.add(index);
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
    // Older tool records have no owner and belong to the root agent.
    const owner = first.type === "work" ? first.owner : sessionId;
    const counts = { failed: 0, cancelled: 0, interrupted: 0, exited: 0 };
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
      if (next.type !== "work" && next.type !== "tool") break;
      if ((next.type === "work" ? next.owner : sessionId) !== owner) break;
      const item = command(next, pair === undefined ? undefined : entries[pair]);
      if (!item) break;
      const { kind, problem } = item;
      if (!problem) groups.successful.add(i);
      if (problem) counts[problem]++;
      if (kind === "edit") edits++;
      else if (kind === "read") reads++;
      else if (kind === "search") searches++;
      else runs++;
      i++;
    }
    if (i === start) i++;
    if (reads + searches + runs + edits > 1) {
      const issues = problems.filter((p) => counts[p]);
      groups.set(start, {
        position: first.position,
        end: i,
        label: [
          summary(reads, searches, runs, edits),
          ...issues.map((p) => counts[p] + " " + p),
        ].join(" · "),
        ...(issues.length && { problem: issues[0] }),
      });
    }
  }
  return groups;
}

// Use the cached command outcomes so streamed text never rebuilds the row map.
export function transcriptRows(
  length: number,
  groups: CommandGroups,
  expanded: ReadonlySet<number>,
  visibility: Visibility,
  reveal?: number,
  target?: number,
) {
  const all = visibility === "everything";
  if (
    !groups.size &&
    !groups.linked.size &&
    (all || (!groups.successful.size && (visibility === "failures" || !groups.details.size)))
  )
    return {};
  const rows: number[] = [];
  const nested = new Set<number>();
  let end = 0;
  for (let i = 0; i < length; i++) {
    if (groups.visibleIndex(i) !== i) continue;
    if (
      !all &&
      i !== target &&
      (groups.successful.has(i) || (visibility === "replies" && groups.details.has(i)))
    )
      continue;
    rows.push(i);
    if (!all) continue;
    const group = groups.get(i);
    if (group && group.position !== reveal && !expanded.has(group.position)) {
      i = group.end - 1;
      continue;
    }
    if (group) end = group.end;
    if (i < end) nested.add(i);
  }
  rows.push(length);
  return { indices: rows, nested };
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
    regroup ||= workKey(data[index]!) !== workKey(entry);
    entries[index] = entry;
  }
  return { entries, historyStart, regroup };
}
