import { sideChatLabels } from "./chatLabels.ts";
import type { PendingBoard, Workflow, WorkflowRun } from "@tuki/protocol";
import type { HostDirectory } from "./linkedHosts";
import type { Thread } from "./model";

export interface WorkflowGate {
  workflowId: string;
  runId: string;
  stepId: string;
}

/** A one-time trigger whose moment has passed can be dismissed but not resumed. */
export function expired({ enabled, definition: { trigger } }: Workflow) {
  return (
    !enabled &&
    trigger.type === "schedule" &&
    trigger.timing.type === "once" &&
    trigger.timing.at <= Date.now()
  );
}

/** Automatic runs share a few places. This one starts its next agents when there is room. */
export const isQueued = (run: WorkflowRun) => run.status === "running" && run.queuedAt != null;

/** The step that needs a decision, or the one that made Tuki pause the trigger. */
function waitingGate(workflow: Workflow): WorkflowGate | undefined {
  const run = workflow.runs[0];
  if (!run) return;
  const step = run.steps.at(-1);
  const waiting = run.status === "waiting" && step?.status === "waiting";
  const paused = workflow.paused && run.status !== "running" && run.status !== "waiting";
  if (waiting || paused)
    return { workflowId: workflow.id, runId: run.id, stepId: step?.id ?? "start" };
}

export function waitingWorkflows(workflows: Workflow[]) {
  return workflows.flatMap((workflow) => {
    const gate = waitingGate(workflow);
    return gate
      ? [
          {
            gate,
            paused: workflow.runs[0]!.status === "waiting" ? undefined : workflow.paused,
            review: expired(workflow) ? "Review stopped run" : "Review and resume",
            workspace: workflow.root,
            title: workflow.definition.name,
            updated: workflow.runs[0]!.startedAt,
          },
        ]
      : [];
  });
}

export function isWaiting(workflows: Workflow[], gate: WorkflowGate) {
  const workflow = workflows.find((w) => w.id === gate.workflowId);
  const current = workflow && waitingGate(workflow);
  return current?.runId === gate.runId && current.stepId === gate.stepId;
}

/** A linked thread that asks for this computer's whiteboard. */
interface BoardRequest {
  board: string;
  threadId: string;
  title: string;
  host: string;
  updated: number;
}

export type AttentionItem = Thread | ReturnType<typeof waitingWorkflows>[number] | BoardRequest;

function waitingThreads(threads: Record<string, Thread>) {
  const waiting = Object.values(threads).filter((t) => t.waiting && !t.archived && !t.transient);
  if (!waiting.some((t) => t.sideChat)) return waiting;
  const labels = sideChatLabels(Object.entries(threads));
  return waiting.map((t) => (t.sideChat ? { ...t, title: labels.get(t.id)! } : t));
}

export function nextWaiting(threads: Record<string, Thread>, selected: string) {
  const waiting = waitingThreads(threads).sort((a, b) => b.updated - a.updated);
  const index = waiting.findIndex((t) => t.id === selected);
  const next = waiting[index + 1] ?? waiting[0];
  return next?.id === selected ? undefined : next;
}

export function attentionItems(
  threads: Record<string, Thread>,
  workflows: Workflow[] = [],
  boards: PendingBoard[] = [],
) {
  const approvals = waitingWorkflows(workflows);
  const items: AttentionItem[] = waitingThreads(threads);
  items.push(...approvals);
  for (const { id, threadId, title, host, requested } of boards)
    items.push({ board: id, threadId, title, host, updated: requested });
  items.sort((a, b) => b.updated - a.updated);
  return { items, workflowCount: approvals.length };
}

interface OtherRequest {
  computer: string;
  workspace: string;
  name: string;
  control?: string;
  id: string;
  title: string;
  updated: number;
  sideChat?: boolean;
}

export type InboxItem = AttentionItem | OtherRequest;

export function inboxItems(
  threads: Record<string, Thread> | undefined,
  workflows: Workflow[] | undefined,
  {
    active,
    disconnected,
    directory,
    hidden,
    original,
    boards,
  }: {
    active: string;
    boards?: PendingBoard[];
    disconnected?: boolean;
    directory?: HostDirectory;
    hidden?: ReadonlySet<string>;
    original?: Record<string, Thread>;
  },
) {
  // The directory and the active viewer reconnect independently.
  const connected =
    !active || (!disconnected && directory?.linked.get(active)?.status === "connected");
  const local = connected ? attentionItems(threads ?? {}, workflows, boards) : attentionItems({});
  const items: InboxItem[] = local.items;
  const offline: string[] = [];
  if (!threads || !directory?.linked.size)
    return { items, offline, workflowCount: local.workflowCount };
  if (active && original) {
    for (const t of waitingThreads(original)) {
      items.push({
        computer: "",
        workspace: t.workspace,
        name: directory.name || "Original host",
        id: t.id,
        title: t.title,
        updated: t.updated,
        sideChat: t.sideChat,
      });
    }
  }
  for (const [computer, row] of directory.linked) {
    if (hidden?.has(computer)) continue;
    if (row.status !== "connected") {
      if (row.status === "offline" || row.status === "connecting") offline.push(row.name);
      continue;
    }
    if (computer === active) {
      if (disconnected) offline.push(row.name);
      continue;
    }
    const labels = sideChatLabels(row.threads);
    for (const [id, t] of row.threads) {
      if (!t.waiting || t.archived) continue;
      items.push({
        computer,
        workspace: t.workspace,
        name: row.name,
        control: row.control,
        id,
        title: labels.get(id) ?? t.title,
        updated: t.updated,
        sideChat: t.sideChat,
      });
    }
  }
  items.sort((a, b) => b.updated - a.updated);
  const currentName = active ? directory.linked.get(active)?.name : directory.name;
  return { items, offline, currentName, workflowCount: local.workflowCount };
}
