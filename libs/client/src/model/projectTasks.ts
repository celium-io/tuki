import type { ProjectTask } from "@tuki/protocol";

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
  const items = Array.from(focus ? visible.values() : tasks).sort((a, b) => a.time - b.time);
  return { byId, downstream, impact, focus, items };
}
