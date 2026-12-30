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

type LabelFolder = Pick<ProjectFolder, "root" | "primary" | "name"> & {
  id?: string | null;
  title?: string;
};
export type ProjectLabelMode = "name" | "distinct" | "compact";

export function projectLabels(
  folders: LabelFolder[] | undefined,
  titles: Record<string, string>,
  mode: ProjectLabelMode = "distinct",
) {
  const byRoot = new Map(folders?.map((f) => [f.root, f]));
  const primary = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const f of folders ?? []) {
    if (!f.id) continue;
    if (f.primary) primary.set(f.id, f.root);
    if (mode === "name") continue;
    const group = f.primary
      ? ["project", titles[f.root] ?? f.title ?? f.name]
      : ["folder", f.id, basename(f.root)];
    const key = JSON.stringify(group);
    const roots = groups.get(key);
    if (roots) roots.push(f.root);
    else groups.set(key, [f.root]);
  }
  const qualifiers = new Map<string, string>();
  for (const roots of groups.values()) {
    if (roots.length < 2) continue;
    // Distinct folder names already identify projects renamed to the same title.
    const sameName = roots.every((root) => basename(root) === basename(roots[0]!));
    const paths = roots.map((path) => {
      const parts = path.split(/[\\/]/).filter(Boolean);
      return sameName ? parts.slice(0, -1) : parts;
    });
    roots.forEach((root, i) => {
      const parts = paths[i]!;
      let suffix = parts.join("/") || root;
      for (let n = 1; n <= parts.length; n++) {
        const candidate = parts.slice(-n).join("/");
        if (paths.every((p, j) => i === j || p.slice(-n).join("/") !== candidate)) {
          suffix = candidate;
          break;
        }
      }
      qualifiers.set(root, suffix);
    });
  }
  function qualify(root: string, name: string) {
    const part = qualifiers.get(root);
    if (!part) return name;
    // Native pickers and narrow headers truncate the end of a long title.
    return mode === "compact" ? part + " · " + name : name + " · " + part;
  }
  function display(root: string) {
    const folder = byRoot.get(root);
    const main = (folder?.id && primary.get(folder.id)) || root;
    const label = qualify(
      main,
      titles[main] ?? byRoot.get(main)?.title ?? byRoot.get(main)?.name ?? basename(main),
    );
    if (!folder?.id || folder.primary) return label;
    const checkout = qualify(root, basename(root));
    return mode === "compact" ? checkout + " · " + label : label + " / " + checkout;
  }
  if (mode === "name") return display;

  // A custom title can itself be a generated label, or the scratch option.
  const labels = new Map<string, string>();
  const taken = new Set(["No Project"]);
  for (const { root, id, primary } of byRoot.values()) {
    if (id && (!primary || qualifiers.has(root))) taken.add(display(root));
  }
  for (const { root, id, primary } of byRoot.values()) {
    let label = display(root);
    if (id && primary && !qualifiers.has(root)) {
      while (taken.has(label)) label = basename(root) + " · " + label;
      taken.add(label);
    }
    labels.set(root, label);
  }
  return (root: string) => labels.get(root) ?? display(root);
}
