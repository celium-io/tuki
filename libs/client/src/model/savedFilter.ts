import type { SidebarFilter, SidebarLayout, ThreadLabel } from "@tuki/protocol";
import type { Thread } from "./model";

// Search and the saved criteria must match the same family member.
export function filterFamily(
  parent: Thread,
  children: Thread[] | undefined,
  matches: (t: Thread) => boolean | undefined,
) {
  const shown = children?.filter(matches) ?? [];
  return shown.length || matches(parent) ? shown : undefined;
}

// A missing reference makes the entire view unavailable, even for Match any.
export function savedFilter(
  filter: SidebarFilter,
  layout: SidebarLayout,
  labels: readonly ThreadLabel[],
) {
  const projects = new Set(filter.projects);
  const catalog = new Set(labels.map((l) => l.id));
  if (
    filter.labels.some((id) => !catalog.has(id)) ||
    filter.projects.some((id) => !layout.projects.includes(id))
  )
    return;
  for (const id of filter.groups) {
    const group = layout.groups.find((g) => g.id === id);
    if (!group) return;
    for (const project of group.projects) projects.add(project);
  }
  const scoped = filter.groups.length > 0 || filter.projects.length > 0;
  return (thread: Thread, project: string, status: string) => {
    if (
      thread.archived ||
      (scoped && !projects.has(project)) ||
      (filter.status !== "all" && status !== filter.status) ||
      (filter.pinnedOnly && !thread.pinned)
    )
      return false;
    const has = (id: string) => !!thread.labelIds?.includes(id);
    return (
      !filter.labels.length ||
      (filter.matchAny ? filter.labels.some(has) : filter.labels.every(has))
    );
  };
}
