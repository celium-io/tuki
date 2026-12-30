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

// Keep direction overrides in saved names out of the adjacent reference.
export function taskDisplayText(value: string) {
  return value.replace(/\p{Bidi_Control}/gu, "").trim();
}

// Graph order follows start time. Use the task part of the ID even for links
// whose targets are archived or unavailable.
export function taskNames(graph?: TaskGraph | null) {
  const titles = new Map(graph?.tasks.map((task) => [task.taskId, task.title]));
  for (const task of graph?.tasks ?? []) {
    for (const id of task.blockers) {
      if (!titles.has(id))
        titles.set(id, graph?.archivedBlockers?.[id]?.title ?? "Unavailable task");
    }
  }
  // Compare invisible variants conservatively without removing joiners from rendered text.
  const key = (title: string) =>
    title
      .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
      .trim()
      .replace(/\s+/g, " ")
      .normalize();
  const keys = new Map<string, string>();
  const counts = new Map<string, number>();
  const short = (id: string) => id.slice(id.lastIndexOf(":") + 1).slice(0, 8);
  const seen = new Set<string>();
  const collisions = new Set<string>();
  for (const [id, raw] of titles) {
    const title = taskDisplayText(raw);
    const visible = key(title);
    const name = visible || "Untitled task";
    titles.set(id, visible ? title : name);
    keys.set(id, name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
    const prefix = short(id);
    if (seen.has(prefix)) collisions.add(prefix);
    seen.add(prefix);
  }
  function reference(id: string) {
    const prefix = short(id);
    let code = "#" + (collisions.has(prefix) ? id : prefix);
    // A literal title may already contain another task's displayed code.
    const title = keys.get(id)!;
    while (counts.has(title + " · " + code)) code = "#" + code;
    return code;
  }
  const duplicate = (id: string) => counts.get(keys.get(id)!)! > 1;
  function label(id: string) {
    const title = titles.get(id)!;
    return duplicate(id) ? title + " · " + reference(id) : title;
  }
  return { reference, label, duplicate, title: (id: string) => titles.get(id)! };
}
