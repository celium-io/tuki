import type { ProjectFolder } from "@tuki/protocol";

export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

export function primaryRoot(folders: ProjectFolder[] | undefined, root: string) {
  const id = folders?.find((folder) => folder.root === root)?.id;
  return (id && folders?.find((folder) => folder.id === id && folder.primary)?.root) || root;
}

export function projectLabel(
  folders: ProjectFolder[] | undefined,
  titles: Record<string, string>,
  root: string,
) {
  const folder = folders?.find((f) => f.root === root);
  const title = titles[primaryRoot(folders, root)] ?? folder?.name ?? basename(root);
  return folder?.id && !folder.primary ? title + " / " + basename(root) : title;
}
