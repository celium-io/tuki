import assert from "node:assert/strict";
import { test } from "node:test";
import { activity, activityTitle, type ActivitySource } from "./activity.ts";
import { projectLabel } from "./projects.ts";

const thread = (id: string, fields: Partial<ActivitySource> = {}): ActivitySource => ({
  id,
  title: "Thread " + id,
  updated: 1,
  ...fields,
});
const list = (...threads: ActivitySource[]) =>
  activity(Object.fromEntries(threads.map((each) => [each.id, each])));

test("what needs an answer comes first, then what runs, then the newest", () => {
  const { recent, ...counts } = list(
    thread("old"),
    thread("new", { updated: 9 }),
    thread("done", { updated: 5, completedTurn: "turn" }),
    thread("runs", { busy: true }),
    thread("asks", { waiting: true, busy: true }),
  );
  assert.deepEqual(
    recent.map(({ id }) => id),
    ["asks", "runs", "new", "done", "old"],
  );
  assert.deepEqual(counts, { running: 1, waiting: 1, completed: 1 });
});

test("put away conversations return only when they need an answer", () => {
  const settled = { organization: { type: "settled" } } as const;
  const { recent, waiting } = list(
    thread("archived", { archived: true, waiting: true }),
    thread("side", { sideChat: true }),
    thread("asking side", { sideChat: true, waiting: true }),
    thread("draft", { transient: true }),
    thread("settled", settled),
    thread("returned", { ...settled, waiting: true }),
  );
  assert.deepEqual(
    recent.map(({ id }) => id),
    ["asking side", "returned"],
  );
  assert.equal(waiting, 2);
});

test("long titles end between characters", () => {
  const title = activityTitle(thread("a", { title: "🌿".repeat(200) }));
  assert.equal(title, "🌿".repeat(79) + "…");
  assert.equal(activityTitle(thread("a", { title: "" })), "New thread");
});

test("a project keeps its chosen name and a worktree says which project it belongs to", () => {
  const folders = [
    { id: "p", name: "garden", root: "/work/garden", primary: true, kind: "external" },
    { id: "p", name: "garden", root: "/trees/spring", primary: false, kind: "external" },
  ] as Parameters<typeof projectLabel>[0];
  assert.equal(projectLabel(folders, {}, "/work/garden"), "garden");
  assert.equal(
    projectLabel(folders, { "/work/garden": "My garden" }, "/trees/spring"),
    "My garden / spring",
  );
  assert.equal(projectLabel(undefined, {}, "C:\\work\\maps"), "maps");
});
