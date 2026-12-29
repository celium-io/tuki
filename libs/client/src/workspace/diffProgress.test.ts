import assert from "node:assert/strict";
import { test } from "node:test";
import { nextUnread, reviewKey, reviewOrder, verifyMark } from "./diffProgress.ts";

const working = { path: "route.txt", revision: "working", status: "M" } as const;
const staged = { ...working, revision: "staged" } as const;

test("review follows the displayed groups and wraps to a skipped working diff", () => {
  const files = reviewOrder([staged, { ...working, revision: "untracked" }, working], true);
  assert.deepEqual(
    files,
    [working, staged, { ...working, revision: "untracked" }],
    "untracked files skipped during review",
  );
  assert.deepEqual(reviewOrder(files, false), [working, staged]);
  assert.deepEqual(reviewOrder(files, undefined), [working, staged]);
  assert.equal(
    nextUnread(files, undefined, () => false),
    working,
  );
  assert.equal(
    nextUnread(files, working, () => false),
    staged,
  );
  assert.equal(
    nextUnread(files, staged, (file) => file !== working),
    working,
  );
  assert.equal(
    nextUnread(files, staged, () => true),
    undefined,
  );
  assert.equal(
    nextUnread(files, staged, (file) => file === working),
    files[2],
  );
});

test("root files stay in place and Next unread follows the displayed folders", () => {
  const changes = [".gitignore", "docs/a.txt", "docs/map/lake.txt", "docs/z.txt", "note.txt"].map(
    (path) => ({ ...working, path }),
  );
  const files = reviewOrder(changes, true);
  assert.deepEqual(
    files.map((file) => file.path),
    [".gitignore", "docs/a.txt", "docs/z.txt", "docs/map/lake.txt", "note.txt"],
    "root files displaced a folder",
  );
  assert.equal(
    nextUnread(files, changes[1], () => false),
    changes[3],
  );
});

test("only the exact verified diff counts and a stale check preserves a newer mark", () => {
  const key = reviewKey("garden", working);
  const neighbor = reviewKey("garden", staged);
  assert.notEqual(key, reviewKey("park", working));
  assert.notEqual(key, reviewKey("garden", { ...working, path: "map.txt" }));
  const data = new Map([
    [key, "one"],
    [neighbor, "two"],
  ]);
  const storage = {
    getItem: (name: string) => data.get(name) ?? null,
    removeItem: (name: string) => data.delete(name),
  };
  assert.equal(verifyMark(storage, key, "one", "changed"), false, "changed diff counted");
  assert.equal(data.has(key), false);
  assert.equal(verifyMark(storage, neighbor, "two", "two"), true);
  data.set(key, "new");
  assert.equal(verifyMark(storage, key, "one", "changed"), false);
  assert.equal(data.get(key), "new");
});
