import type { HostsPatch, HostProject, HostStatus, HostThread } from "@tuki/protocol";

export interface LinkedHost {
  control?: string;
  name: string;
  origin: string;
  status: HostStatus;
  seen?: number;
  projects: HostProject[];
  threads: ReadonlyMap<string, HostThread>;
}

export interface HostDirectory {
  execution?: boolean;
  name?: string;
  linked: ReadonlyMap<string, LinkedHost>;
}

export function patchHosts(previous: HostDirectory | undefined, patch: HostsPatch): HostDirectory {
  const linked = new Map(previous?.linked);
  for (const [id, change] of Object.entries(patch.linked)) {
    if (!change) {
      linked.delete(id);
      continue;
    }
    const old = linked.get(id);
    let threads = old?.threads ?? new Map<string, HostThread>();
    if (change.threads) {
      const next = new Map(threads);
      for (const [key, thread] of Object.entries(change.threads)) {
        if (thread) next.set(key, thread);
        else next.delete(key);
      }
      threads = next;
    }
    linked.set(id, {
      name: change.name ?? old?.name ?? change.origin,
      origin: change.origin,
      control: change.control,
      status: change.status,
      seen: change.seen,
      projects: change.projects ?? old?.projects ?? [],
      threads,
    });
  }
  return { name: patch.name, execution: patch.execution, linked };
}

// A new subscription or a fresh list after reconnect is a baseline, never an alert.
export function linkedAlert(
  previous: HostDirectory | undefined,
  next: HostDirectory | undefined,
  hidden: ReadonlySet<string>,
  mode: string,
) {
  if (!previous || !next || (mode !== "attention" && mode !== "all")) return;
  for (const [id, row] of next.linked) {
    const before = previous.linked.get(id);
    if (
      hidden.has(id) ||
      row.status !== "connected" ||
      before?.status !== "connected" ||
      row.threads === before.threads ||
      row.control !== before.control
    )
      continue;
    for (const [thread, current] of row.threads) {
      const old = before.threads.get(thread);
      if (!old || current.archived || current.sideChat) continue;
      if (current.waiting && !old.waiting) return { host: id, thread, waiting: true };
      if (
        mode === "all" &&
        old.busy &&
        !current.busy &&
        !current.waiting &&
        current.organization?.type !== "snoozed" &&
        (current.failed ||
          (!current.quietCompletion &&
            !row.projects.some((p) => p.root === current.workspace && p.snoozed)))
      )
        return { host: id, thread, waiting: false };
    }
  }
}
