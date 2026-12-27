import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProjectTask } from "@tuki/protocol";
import { blockerChoices, pendingBlockers, projectTasks } from "./projectTasks.ts";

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
