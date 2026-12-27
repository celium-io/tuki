import type { ProjectFolder } from "@tuki/protocol";

export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

export function primaryRoot(folders: ProjectFolder[] | undefined, root: string) {
  const id = folders?.find((folder) => folder.root === root)?.id;
  return (id && folders?.find((folder) => folder.id === id && folder.primary)?.root) || root;
}

// A branch can outlive the last conversation using it. Keep the checkout
// registered for Git without suggesting it for unrelated new work.
export function projectChoices({
  projects,
  projectFolders,
  automatedWorktrees,
  threads,
  schedules,
  workflows,
}: {
  projects: string[];
  projectFolders?: ProjectFolder[];
  automatedWorktrees?: string[];
  threads: Record<string, { workspace: string }>;
  schedules: { spec: { root: string } }[];
  workflows: { root: string }[];
}) {
  if (!projectFolders?.some((f) => f.kind === "worktree")) return projects;
  const unused = new Set(
    projectFolders.filter((f) => f.kind === "worktree" && !f.primary).map((f) => f.root),
  );
  for (const t of Object.values(threads)) unused.delete(t.workspace);
  if (automatedWorktrees) {
    for (const root of automatedWorktrees) unused.delete(root);
  } else {
    // Older hosts only send the definitions available to this viewer.
    for (const s of schedules) unused.delete(s.spec.root);
    for (const w of workflows) unused.delete(w.root);
  }
  return projects.filter((p) => !unused.has(p));
}

export function projectLabels(
  folders: ProjectFolder[] | undefined,
  titles: Record<string, string>,
  mode: "name" | "distinct" = "distinct",
) {
  const byRoot = new Map(folders?.map((f) => [f.root, f]));
  const primary = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const f of folders ?? []) {
    if (!f.primary || !f.id) continue;
    primary.set(f.id, f.root);
    if (mode === "name") continue;
    const title = titles[f.root] ?? f.name;
    const roots = groups.get(title);
    if (roots) roots.push(f.root);
    else groups.set(title, [f.root]);
  }
  const labels = new Map<string, string>();
  for (const [title, roots] of groups) {
    if (roots.length < 2) continue;
    const parents = roots.map((path) => path.split(/[\\/]/).filter(Boolean).slice(0, -1));
    roots.forEach((root, i) => {
      const parts = parents[i]!;
      let suffix = root;
      for (let n = 1; n <= parts.length; n++) {
        const candidate = parts.slice(-n).join("/");
        if (parents.every((p, j) => i === j || p.slice(-n).join("/") !== candidate)) {
          suffix = candidate;
          break;
        }
      }
      labels.set(root, title + " · " + suffix);
    });
  }
  return (root: string) => {
    const folder = byRoot.get(root);
    const main = (folder?.id && primary.get(folder.id)) || root;
    const label = labels.get(main) ?? titles[main] ?? byRoot.get(main)?.name ?? basename(main);
    return folder?.id && !folder.primary ? label + " / " + basename(root) : label;
  };
}
