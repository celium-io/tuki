import assert from "node:assert/strict";
import type { Workflow } from "@tuki/protocol";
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
  const [renamed] = automationHistory(
    [row("one", "first", "older", 1)],
    automationIndex(
      [],
      [
        {
          id: "first",
          root: "demo",
          revision: "updated",
          enabled: false,
          nextRunAt: null,
          pendingDeliveries: [],
          runs: [],
          definition: { name: "Weekly", steps: [], trigger: { type: "manual" } },
        },
      ],
    ),
  );
  assert.ok(renamed && "runs" in renamed);
  assert.equal(renamed.title, "Weekly");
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

test("a first-step approval joins older runs without inventing threads in other sections", () => {
  const flow: Workflow = {
    root: "demo",
    id: "daily",
    revision: "1",
    enabled: true,
    nextRunAt: null,
    definition: {
      name: "Daily",
      trigger: { type: "manual" },
      steps: [{ id: "check", run: { type: "approval", question: "Continue?" } }],
    },
    pendingDeliveries: [],
    runs: [
      {
        id: "new",
        source: "manual",
        startedAt: 20,
        status: "waiting",
        steps: [{ id: "check", status: "waiting", tasks: [] }],
      },
      {
        id: "old",
        source: "manual",
        startedAt: 10,
        status: "rejected",
        steps: [{ id: "check", status: "rejected", tasks: [] }],
      },
    ],
  };
  const index = automationIndex([], [flow]);
  const rows = automationHistory([], index, [flow]);
  assert.equal(rows.length, 1);
  const group = rows[0]!;
  assert.ok("runs" in group);
  assert.deepEqual(
    group.runs.map((r) => [r.started, r.status, r.rows.length]),
    [
      [20, "waiting", 0],
      [10, "rejected", 0],
    ],
  );
  assert.deepEqual(automationHistory([], index), []);
});

test("a paused workflow still opens from Projects after its task threads leave the section", () => {
  const flow: Workflow = {
    root: "demo",
    id: "daily",
    revision: "1",
    enabled: false,
    paused: "Interrupted",
    nextRunAt: null,
    definition: {
      name: "Daily",
      trigger: { type: "webhook" },
      steps: [
        { id: "check", run: { type: "agents", agents: [{ provider: "demo", prompt: "Go" }] } },
      ],
    },
    pendingDeliveries: [],
    runs: [
      {
        id: "new",
        source: "Webhook",
        startedAt: 20,
        status: "interrupted",
        steps: [
          {
            id: "check",
            status: "interrupted",
            tasks: [{ threadId: "archived", taskId: "task", status: "interrupted" }],
          },
        ],
      },
    ],
  };
  const index = automationIndex([], [flow]);
  const [group] = automationHistory([], index, [flow]);
  assert.ok(group && "runs" in group);
  assert.deepEqual(group.runs, [{ id: "new", started: 20, status: "interrupted", rows: [] }]);
  assert.deepEqual(automationHistory([], index, [{ ...flow, paused: undefined }]), []);
});

test("a run that waits for a free place is queued until its agents start", () => {
  const flow: Workflow = {
    root: "demo",
    id: "daily",
    revision: "1",
    enabled: true,
    nextRunAt: null,
    definition: {
      name: "Daily",
      trigger: { type: "webhook" },
      steps: [
        { id: "check", run: { type: "agents", agents: [{ provider: "demo", prompt: "Go" }] } },
      ],
    },
    pendingDeliveries: [],
    runs: [
      { id: "new", source: "Webhook", startedAt: 20, queuedAt: 20, status: "running", steps: [] },
    ],
  };
  const status = (runs: Workflow["runs"]) => {
    const workflows = [{ ...flow, runs }];
    const [group] = automationHistory([], automationIndex([], workflows), workflows);
    assert.ok(group && "runs" in group);
    return group.runs[0]?.status;
  };
  const [run] = flow.runs;
  assert.ok(run);
  assert.equal(status([run]), "queued");
  assert.equal(status([{ ...run, queuedAt: undefined }]), "running");
  assert.equal(status([{ ...run, status: "cancelled" }]), "cancelled");
});
