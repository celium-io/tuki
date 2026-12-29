import type { Change } from "../platform/workspace";

export type Diff = Pick<Change, "path" | "revision">;

export function reviewKey(scope: string, file: Diff) {
  return "tuki.viewed." + JSON.stringify([scope, file.revision, file.path]);
}

// Root files keep their place in Git's list. Only named folders collect later siblings.
export function groupChanges(changes: Change[]) {
  const rows: (Change | { folder: string; files: Change[] })[] = [];
  const folders = new Map<string, Change[]>();
  for (const change of changes) {
    const folder = change.path.slice(0, change.path.lastIndexOf("/") + 1);
    if (!folder) {
      rows.push(change);
      continue;
    }
    let files = folders.get(folder);
    if (!files) {
      files = [];
      folders.set(folder, files);
      rows.push({ folder, files });
    }
    files.push(change);
  }
  return rows;
}

export function canReview(revision: Diff["revision"], browseProject: boolean | undefined) {
  return revision !== "untracked" || browseProject === true;
}

export function reviewOrder(changes: Change[], browseProject: boolean | undefined) {
  const includeUntracked = canReview("untracked", browseProject);
  return [
    changes.filter((change) => change.revision === "working"),
    changes.filter((change) => change.revision === "staged"),
    changes.filter((change) => includeUntracked && change.revision === "untracked"),
  ]
    .flatMap(groupChanges)
    .flatMap((row) => ("folder" in row ? row.files : row));
}

export function nextUnread(
  files: Diff[],
  current: Diff | undefined,
  viewed: (file: Diff) => boolean,
) {
  const start = files.findIndex(
    (file) => file.path === current?.path && file.revision === current.revision,
  );
  const candidates = start < 0 ? files.length : files.length - 1;
  for (let offset = 1; offset <= candidates; offset++) {
    const file = files[(start + offset) % files.length]!;
    if (!viewed(file)) return file;
  }
}

// Another window may have replaced the mark while Git was reading the diff.
export function verifyMark(
  storage: Pick<Storage, "getItem" | "removeItem">,
  key: string,
  saved: string,
  version: string,
) {
  if (storage.getItem(key) !== saved) return false;
  if (saved === version && version !== "") return true;
  storage.removeItem(key);
  return false;
}
