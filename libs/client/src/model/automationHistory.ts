import type { ScheduledTask, Workflow, WorkflowRun, WorkflowStatus } from "@tuki/protocol";
import { isQueued, needsAttention, waitingGate } from "./attention.ts";
import type { Thread } from "./model";

export type HistoryRow = { thread: Thread; depth: number; label?: string };
type Run = {
  id: string;
  started: number;
  rows: HistoryRow[];
  /** A queued run waits for other agents to finish. */
  status?: WorkflowStatus | "queued";
};
export type History = { key: string; title: string; runs: Run[] };

const runStatus = (run: WorkflowRun) => (isQueued(run) ? "queued" : run.status);

export function automationIndex(schedules: ScheduledTask[], workflows: Workflow[]) {
  const names = new Map(schedules.map((s) => [s.id, s.spec.name]));
  const workflowNames = new Map(workflows.map((w) => [w.id, w.definition.name]));
  const runs = new Map<string, { workflow: Workflow; run: Workflow["runs"][number] }>();
  const tasks = new Map<string, { step: string; agent: number; position: number }>();
  for (const workflow of workflows) {
    for (const run of workflow.runs) {
      runs.set(run.id, { workflow, run });
      for (const step of run.steps)
        step.tasks.forEach((task, i) =>
          tasks.set(task.threadId, { step: step.id, agent: i + 1, position: tasks.size }),
        );
    }
  }
  return { names, workflowNames, runs, tasks };
}

const scheduleKey = (id: string) => "schedule:" + id;
const runTime = (t: Thread) => t.scheduleStartedAt ?? t.workflowStartedAt ?? t.updated;
export const runLabel = (t: Thread) =>
  new Date(runTime(t)).toLocaleString() + (t.scheduleStatus ? " · " + t.scheduleStatus : "");

export type ScheduleRow = Thread & { scheduleRuns?: Thread[] };

// Keep the first position in the caller's order, then show the history by start time.
// Requests always need their own actionable row.
export function scheduleRows(
  threads: Thread[],
  project: (root: string) => string = (root) => root,
  separate?: (thread: Thread) => boolean,
) {
  const rows: ScheduleRow[] = [];
  const groups = new Map<string, Thread[]>();
  for (const t of threads) {
    if (!t.scheduleId || needsAttention(t) || separate?.(t)) {
      rows.push(t);
      continue;
    }
    const key = JSON.stringify([
      project(t.workspace),
      !!t.archived,
      t.organization?.type ?? "active",
      scheduleKey(t.scheduleId),
    ]);
    const found = groups.get(key);
    if (found) found.push(t);
    else {
      const scheduleRuns = [t];
      groups.set(key, scheduleRuns);
      rows.push({ ...t, scheduleRuns });
    }
  }
  for (const runs of groups.values()) runs.sort((a, b) => runTime(b) - runTime(a));
  return rows;
}

// Keep grouping local to each project and organization section. A run keeps
// its own thread and ordinary subthreads, including after a template is removed.
export function automationHistory(
  rows: HistoryRow[],
  index: ReturnType<typeof automationIndex>,
  workflows: Workflow[] = [],
) {
  const result: (HistoryRow | History)[] = [];
  const groups = new Map<string, History>();
  function history(key: string, title: string) {
    let group = groups.get(key);
    if (!group) {
      group = { key, title, runs: [] };
      groups.set(key, group);
      result.push(group);
    }
    return group;
  }
  const byRun = new Map<string, Run>();
  let parent: Run | undefined;
  const order = new Map<string, number>();
  let position = 0;
  for (const row of rows) {
    const t = row.thread;
    if (row.depth && parent) {
      order.set(t.id, position);
      parent.rows.push(row);
      continue;
    }
    parent = undefined;
    const workflowRun = t.workflowRunId;
    const schedule = t.scheduleId;
    if (!workflowRun && !schedule) {
      result.push(row);
      continue;
    }
    const known = workflowRun ? index.runs.get(workflowRun) : undefined;
    const key = schedule
      ? scheduleKey(schedule)
      : "workflow:" + (t.workflowId ?? known?.workflow.id ?? workflowRun);
    const group = history(
      key,
      schedule
        ? (index.names.get(schedule) ?? t.title)
        : (index.workflowNames.get(t.workflowId ?? known?.workflow.id ?? "") ??
            t.workflowName ??
            "Earlier workflow"),
    );
    const id = workflowRun ?? t.id;
    parent = byRun.get(id);
    if (!parent) {
      parent = {
        id,
        started: t.scheduleStartedAt ?? t.workflowStartedAt ?? known?.run.startedAt ?? t.updated,
        rows: [],
        status: known && runStatus(known.run),
      };
      byRun.set(id, parent);
      group.runs.push(parent);
    }
    const task = index.tasks.get(t.id);
    const name = t.workflowStep ?? task?.step;
    const agent = t.workflowAgent ?? task?.agent;
    position = task?.position ?? 0;
    order.set(t.id, position);
    let label: string | undefined;
    if (name && agent) {
      const heading = t.title.endsWith(" / " + name) ? name : t.title;
      label = heading + " · " + agent;
    } else if (schedule && t.title === group.title && t.scheduleStatus) {
      label = t.scheduleStatus[0]!.toUpperCase() + t.scheduleStatus.slice(1);
    }
    parent.rows.push({ ...row, label });
  }
  // Keep decisions in Projects even if all task threads moved to another section.
  for (const flow of workflows) {
    const gate = waitingGate(flow);
    for (const run of flow.runs) {
      if (byRun.has(run.id)) continue;
      if (run.id !== gate?.runId && run.steps.some((step) => step.tasks.length)) continue;
      history("workflow:" + flow.id, flow.definition.name).runs.push({
        id: run.id,
        started: run.startedAt,
        status: runStatus(run),
        rows: [],
      });
    }
  }
  for (const run of byRun.values())
    run.rows.sort((a, b) => order.get(a.thread.id)! - order.get(b.thread.id)!);
  for (const group of groups.values()) group.runs.sort((a, b) => b.started - a.started);
  return result;
}
