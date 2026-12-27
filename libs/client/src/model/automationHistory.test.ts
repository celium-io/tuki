import assert from "node:assert/strict";
import { test } from "node:test";
import { automationIndex, automationHistory, type HistoryRow } from "./automationHistory.ts";

test("group by durable IDs after templates disappear, newest first with the original launch time", () => {
  const row = (id: string, workflowId: string, run: string, time: number): HistoryRow => ({
    depth: 0,
    thread: {
      id,
      workspace: "demo",
      title: "Daily / review",
      draft: "",
      provider: "demo",
      updated: 10 - time,
      workflowId,
      workflowRunId: run,
      workflowName: "Daily",
      workflowStartedAt: time,
      workflowStep: "review",
      workflowAgent: 1,
    },
  });
  const rows = automationHistory(
    [
      row("one", "first", "older", 1),
      row("two", "second", "other", 2),
      row("three", "first", "latest", 3),
    ],
    automationIndex([], []),
  );
  assert.equal(rows.length, 2);
  const group = rows[0]!;
  assert.ok("runs" in group);
  assert.deepEqual(
    group.runs.map((r) => [r.id, r.started]),
    [
      ["latest", 3],
      ["older", 1],
    ],
  );
  assert.equal(group.runs[0]?.rows[0]?.label, "review · 1");
});

test("an expanded schedule shows outcomes, preserves renames and keeps replies with their run", () => {
  const thread = {
    workspace: "demo",
    title: "Links",
    draft: "",
    provider: "demo",
    updated: 10,
  };
  const scheduled = { ...thread, scheduleId: "links", scheduleStatus: "completed" as const };
  const rows = automationHistory(
    [
      { depth: 0, thread: { ...scheduled, id: "recent", scheduleStartedAt: 9 } },
      { depth: 1, thread: { ...thread, id: "reply", title: "Check again" } },
      { depth: 0, thread: { ...scheduled, id: "prior", title: "Follow up", scheduleStartedAt: 2 } },
    ],
    automationIndex([], []),
  );
  const group = rows[0]!;
  assert.ok("runs" in group);
  assert.deepEqual(
    group.runs.map((run) => run.rows.map((row) => row.label ?? row.thread.title)),
    [["Completed", "Check again"], ["Follow up"]],
  );
});
