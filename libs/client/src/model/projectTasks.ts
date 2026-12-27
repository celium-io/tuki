import type { ProjectTask, TaskGraph } from "@tuki/protocol";

export function projectTasks(tasks: ProjectTask[], trace: string) {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const downstream = new Map<string, ProjectTask[]>();
  for (const t of tasks) {
    if (t.status === "completed" || t.status === "cancelled") continue;
    for (const id of t.blockers) {
      if (byId.get(id)?.status === "completed") continue;
      const group = downstream.get(id) ?? [];
      group.push(t);
      downstream.set(id, group);
    }
  }
  // Keep a selected trace stable even if a different bottleneck grows.
  const focus = trace && byId.has(trace) && downstream.has(trace) ? trace : "";
  let impact: [string, ProjectTask[]] | undefined;
  for (const edge of downstream) {
    if (!byId.has(edge[0])) continue;
    if (focus === edge[0]) {
      impact = edge;
      break;
    }
    if (!impact || edge[1].length > impact[1].length) impact = edge;
  }
  const visible = new Map<string, ProjectTask>();
  if (focus) {
    // Breadth first traversal also handles a diamond without drawing its end twice.
    visible.set(focus, byId.get(focus)!);
    for (const id of visible.keys()) {
      for (const next of downstream.get(id) ?? []) visible.set(next.taskId, next);
    }
  }
  const items = Array.from(focus ? visible.values() : tasks).sort(
    (a, b) =>
      (a.created ?? a.time) - (b.created ?? b.time) ||
      (a.created && b.created ? a.taskId.localeCompare(b.taskId) : 0),
  );
  return { byId, downstream, impact, focus, items };
}

export function pendingBlockers(
  task: ProjectTask,
  byId: Map<string, ProjectTask>,
  archived?: TaskGraph["archivedBlockers"],
) {
  return task.status === "completed" || task.status === "cancelled"
    ? 0
    : task.blockers.filter((id) => (byId.get(id) ?? archived?.[id])?.status !== "completed").length;
}

// Cycle detection includes finished tasks even when the impact trace skips them.
export function blockerChoices(tasks: ProjectTask[], task: ProjectTask) {
  const dependents = new Map<string, string[]>();
  for (const item of tasks)
    for (const id of item.blockers) {
      const children = dependents.get(id) ?? [];
      children.push(item.taskId);
      dependents.set(id, children);
    }
  const excluded = new Set([task.taskId]);
  for (const id of excluded) for (const child of dependents.get(id) ?? []) excluded.add(child);
  return tasks.filter(
    (t) =>
      !excluded.has(t.taskId) && t.status !== "unavailable" && !task.blockers.includes(t.taskId),
  );
}
