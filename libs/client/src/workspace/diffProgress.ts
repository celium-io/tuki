import type { Change } from "../platform/workspace";

export type Diff = Pick<Change, "path" | "revision">;

export function reviewKey(scope: string, file: Diff) {
  return "tuki.viewed." + JSON.stringify([scope, file.revision, file.path]);
}

export function reviewOrder(changes: Change[], includeUntracked = true) {
  return [
    ...changes.filter((change) => change.revision === "working"),
    ...changes.filter((change) => change.revision === "staged"),
    ...changes.filter((change) => includeUntracked && change.revision === "untracked"),
  ];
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
