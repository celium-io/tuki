import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProjectTask } from "@tuki/protocol";
import { blockerChoices, pendingBlockers, projectTasks, taskNames } from "./projectTasks.ts";

const task = (
  taskId: string,
  blockers: string[] = [],
  status: ProjectTask["status"] = "running",
): ProjectTask => ({
  parentId: "guide",
  childId: taskId,
  taskId,
  title: taskId,
  time: 1,
  status,
  blockers,
});
test("trace follows open paths and visits a shared dependent once", () => {
  const tasks = [
    task("root"),
    task("a", ["root"]),
    task("b", ["root"]),
    task("both", ["a", "b"]),
    task("done", ["root"], "completed"),
    task("later", ["done"]),
    task("stopped", ["root"], "cancelled"),
  ];
  const result = projectTasks(tasks, "root");
  assert.equal(result.impact?.[0], "root");
  assert.deepEqual(
    result.items.map((t) => t.taskId),
    ["root", "a", "b", "both"],
  );
  assert.equal(projectTasks(tasks, "a").impact?.[0], "a");
});
test("an unavailable blocker still appears on the card without becoming a trace target", () => {
  const visible = [task("publish", ["missing"])];
  const result = projectTasks(visible, "missing");
  assert.equal(result.focus, "");
  assert.equal(result.impact, undefined);
  assert.deepEqual(result.items, visible);
});
test("only completed archived prerequisites clear their links", () => {
  const open = task("publish", ["done", "cancelled", "missing"]);
  assert.equal(
    pendingBlockers(open, new Map(), {
      done: { title: "Checked", status: "completed" },
      cancelled: { title: "Cancelled", status: "cancelled" },
    }),
    2,
  );
});
test("long chains are iterative and do not change the order of the server snapshot", () => {
  const tasks = Array.from({ length: 10000 }, (_, i) =>
    task(String(i), i ? [String(i - 1)] : []),
  ).reverse();
  assert.equal(projectTasks(tasks, "0").items.length, 10000);
  assert.equal(tasks[0]?.taskId, "9999");
});

test("closed tasks keep links without warnings and still prevent indirect cycles", () => {
  const root = task("root"),
    done = task("done", ["root"], "completed"),
    cancelled = task("cancelled", ["done"], "cancelled"),
    other = task("other");
  const tasks = [root, done, cancelled, other];
  const { byId } = projectTasks(tasks, "");
  assert.equal(pendingBlockers(done, byId), 0);
  assert.equal(pendingBlockers(task("closed", ["root"], "cancelled"), byId), 0);
  assert.equal(pendingBlockers(task("open", ["cancelled"]), byId), 1);
  assert.deepEqual(blockerChoices(tasks, root), [other]);
});

test("task references survive sorting, collapsed whitespace and shared ID prefixes", () => {
  const tasks = [
    { ...task("thread:8bd0e11a-01"), title: "Label pots" },
    { ...task("thread:8bd0e11a-02"), title: "Label  pots" },
    { ...task("thread:33442579-ab", ["archive:12345678", "gone:1", "gone:2"]), title: "East plan" },
  ];
  const graph = {
    tasks,
    revision: "a",
    archivedBlockers: { "archive:12345678": { title: "Label pots", status: "completed" as const } },
  };
  for (const order of [tasks, tasks.toReversed()]) {
    const { reference, label } = taskNames({ ...graph, tasks: order });
    assert.equal(label("thread:8bd0e11a-01"), "Label pots · #thread:8bd0e11a-01");
    assert.equal(label("thread:8bd0e11a-02"), "Label  pots · #thread:8bd0e11a-02");
    assert.equal(label("archive:12345678"), "Label pots · #12345678");
    assert.equal(label("thread:33442579-ab"), "East plan");
    assert.equal(reference("thread:33442579-ab"), "#33442579");
    assert.notEqual(label("gone:1"), label("gone:2"));
  }
});

test("literal task titles cannot impersonate a generated reference", () => {
  const tasks = [
    { ...task("thread:aabbccdd-01"), title: "Label pots" },
    { ...task("thread:11223344-02"), title: "Label pots" },
    { ...task("thread:3"), title: "Label pots · #aabbccdd" },
    { ...task("thread:4"), title: "Label  pots · ##aabbccdd" },
  ];
  const { label, reference } = taskNames({ revision: "a", tasks });
  assert.equal(label("thread:3"), "Label pots · #aabbccdd");
  assert.equal(label("thread:aabbccdd-01"), "Label pots · ###aabbccdd");
  assert.equal(reference("thread:aabbccdd-01"), "###aabbccdd");
  assert.equal(label("thread:11223344-02"), "Label pots · #11223344");
});

test("invisible marks cannot hide duplicate tasks or reorder their codes", () => {
  const tasks = [
    { ...task("garden:1"), title: "Label pots" },
    { ...task("garden:2"), title: "Label pots\u200e" },
    { ...task("garden:3"), title: "Label pots\u202e" },
    { ...task("garden:4"), title: "Label\u200b pots" },
    { ...task("garden:5"), title: "\u202e" },
    { ...task("garden:6"), title: "Untitled task" },
    { ...task("garden:7"), title: "👩‍🌾" },
  ];
  const { label } = taskNames({ revision: "a", tasks });
  assert.equal(label("garden:1"), "Label pots · #1");
  assert.equal(label("garden:2"), "Label pots · #2");
  assert.equal(label("garden:3"), "Label pots · #3");
  assert.match(label("garden:4"), / · #4$/);
  assert.equal(label("garden:5"), "Untitled task · #5");
  assert.equal(label("garden:6"), "Untitled task · #6");
  assert.equal(label("garden:7"), "👩‍🌾");
  assert.equal(tasks[1]!.title, "Label pots\u200e");
});
