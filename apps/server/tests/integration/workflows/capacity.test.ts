import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Workflow, WorkflowDefinition, WorkflowTarget } from "@tuki/protocol";
import {
  connect,
  primary,
  request,
  restartAfter,
  serverLog,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

const slow = { timeout: 20000 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const enableLab = () =>
  request({ type: "preferences", changes: { labWorkflows: true, labScheduledTasks: true } });
const key = ({ root, id, revision }: WorkflowTarget) => ({ root, id, revision });

function flow(id: string): Workflow {
  const found = primary.views.findLast((v) => v.workflows)?.workflows?.find((w) => w.id === id);
  assert.ok(found, "expected the workflow in the latest update");
  return found;
}
function task(id: string) {
  const found = primary.views.findLast((v) => v.schedules)?.schedules?.find((s) => s.id === id);
  assert.ok(found, "expected the scheduled task in the latest update");
  return found;
}
const launched = (id: string) =>
  flow(id).runs[0]?.steps.reduce((count, step) => count + step.tasks.length, 0) ?? 0;

const agents = (...prompts: string[]): WorkflowDefinition["steps"] => [
  {
    id: "work",
    run: { type: "agents", agents: prompts.map((prompt) => ({ provider: "claude", prompt })) },
  },
];
const hold = (count: number) => Array<string>(count).fill("hold command");

async function timed(root: string, name: string, at: number, steps: WorkflowDefinition["steps"]) {
  const trigger = { type: "schedule", timing: { type: "once", at } } as const;
  const saved = await request({
    type: "createWorkflow",
    root,
    definition: { name, steps, trigger },
  });
  await request({ type: "setWorkflowEnabled", target: key(saved), enabled: true });
  return saved.id;
}
async function schedule(
  root: string,
  at: number,
  { prompt = "hold command", provider = "claude" } = {},
) {
  const timing = { type: "once", at } as const;
  const spec = { name: "Task", root, provider, prompt, timing };
  return (await request({ type: "createSchedule", spec })).id;
}
const cancel = (id: string) =>
  request({ type: "cancelWorkflow", target: key(flow(id)), runId: flow(id).runs[0]!.id });
const stop = (id: string) =>
  request({ type: "thread", threadId: task(id).lastThreadId!, action: { type: "stop" } });
const starts = (t: TestContext, id: string, count: number) =>
  t.waitFor(() => assert.equal(launched(id), count), slow);
const waits = (t: TestContext, id: string) =>
  t.waitFor(() => assert.ok(flow(id).runs[0]?.queuedAt), slow);

test("scheduled tasks and workflow agents share four places in due order", async (t) => {
  await enableLab();
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 4000;
  // Create them out of order, so only the due time can explain the result.
  const last = await timed(root, "Last", at + 400, agents(...hold(1)));
  const later = await schedule(root, at + 300);
  const group = await timed(root, "Group", at + 200, agents(...hold(3)));
  const tasks = [await schedule(root, at + 100), await schedule(root, at)];
  await restartAfter(at + 500, { reportSchedulerPasses: true });
  t.after(() => restartAfter(0));
  // Count only complete passes that began after the change under test. An
  // in-flight pass or a delayed log line cannot establish that work stayed queued.
  const passes = async (count: number) => {
    const after = Date.now();
    await t.waitFor(() => {
      const completed = serverLog().matchAll(/^scheduler pass completed (\d+)\r?\n/gm);
      assert.ok(Array.from(completed).filter((match) => Number(match[1]) > after).length >= count);
    }, slow);
  };
  const settled = () => {
    for (const id of [group, last]) assert.ok(flow(id).runs[0]?.queuedAt);
    for (const id of tasks) assert.ok(task(id).lastThreadId);
  };
  // A timeout hides the reason, so the checks below come before the same check again.
  await t.waitFor(settled, slow).catch(() => {});
  // Two places are free, but the group needs three and joined the line first.
  await passes(3);
  assert.equal(launched(group), 0, "A step must wait until all its agents fit");
  assert.equal(task(later).lastThreadId, null, "A later task must not pass a waiting step");
  assert.equal(launched(last), 0, "A later workflow must not pass a waiting step");
  settled();
  assert.equal(flow(group).runs[0]!.queuedAt, at + 200);
  const viewer = await connect();
  const queued = viewer.views[0].workflows?.find((w) => w.id === group);
  assert.ok(queued);
  assert.equal(queued.runs[0]?.queuedAt, at + 200);

  const { revision } = flow(group);
  await assert.rejects(
    viewer.request({
      type: "editWorkflow",
      target: key(queued),
      definition: { ...queued.definition, trigger: { type: "manual" } },
    }),
    /active run/,
  );
  await passes(2);
  assert.equal(flow(group).revision, revision, "Waiting must not save the run every second");
  assert.equal(flow(group).runs[0]!.queuedAt, at + 200);

  await stop(tasks[0]!);
  await starts(t, group, 3);
  assert.equal(flow(group).runs[0]!.queuedAt, undefined);
  await passes(3);
  assert.equal(task(later).lastThreadId, null, "Workflow agents must hold places too");
  assert.equal(launched(last), 0, "Workflow agents must hold places too");

  // A person never waits for a place.
  const manual = await request({
    type: "createWorkflow",
    root,
    definition: { name: "By hand", steps: agents(...hold(1)), trigger: { type: "manual" } },
  });
  await request({ type: "runWorkflow", target: key(manual) });
  await starts(t, manual.id, 1);

  // Its agent still uses a place, so stopping one task leaves no room.
  const stoppedId = task(tasks[1]!).lastThreadId!;
  await stop(tasks[1]!);
  // Stop can acknowledge while the scheduled agent still holds its place.
  await t.waitFor(() => {
    const stopped = viewer.views.findLast((v) => v.threads?.[stoppedId])?.threads?.[stoppedId];
    assert.ok(stopped?.scheduleStatus === "stopped" || stopped?.scheduleStatus === "interrupted");
    assert.equal(stopped.running, false);
  }, slow);
  await passes(3);
  assert.equal(task(later).lastThreadId, null, "A run started by hand must hold a place");
  await cancel(manual.id);
  await t.waitFor(() => assert.ok(task(later).lastThreadId), slow);
  await passes(3);
  assert.equal(launched(last), 0);
  await cancel(group);
  await starts(t, last, 1);
  await cancel(last);
  await stop(later);
});

test("a step larger than the limit starts alone, survives a restart and can be cancelled", async (t) => {
  await enableLab();
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 3000;
  const first = await schedule(root, at);
  const large = await timed(root, "Large", at + 100, agents(...hold(5)));
  const small = await timed(root, "Small", at + 200, agents(...hold(1)));
  await t.waitFor(() => assert.ok(task(first).lastThreadId), slow);
  await waits(t, large);
  await waits(t, small);
  await cancel(small);
  await t.waitFor(() => assert.equal(flow(small).runs[0]!.status, "cancelled"), slow);
  assert.equal(flow(small).runs[0]!.queuedAt, undefined);

  await restartAfter(Date.now());
  // The restart ended the task. The waiting run was never at risk.
  await starts(t, large, 5);
  assert.equal(flow(large).runs.length, 1);
  assert.equal(flow(large).runs[0]!.status, "running");
  assert.equal(launched(small), 0, "A cancelled run must leave the line");

  const next = await schedule(root, Date.now() + 1000);
  await pause(3500);
  assert.equal(task(next).lastThreadId, null, "Nothing may join a step over the limit");
  await cancel(large);
  await t.waitFor(() => assert.ok(task(next).lastThreadId), slow);
  await stop(next);
});

test("a run joins the line only between steps", async (t) => {
  await enableLab();
  const { root } = await request({ type: "projects" });
  const busy = await schedule(root, Date.now() + 1000);
  await t.waitFor(() => assert.ok(task(busy).lastThreadId), slow);
  const summary = agents(...hold(4)).map((step) => ({ ...step, id: "summary" }));
  const at = Date.now() + 2000;
  // One reviewer finishes while the other still works or waits for a person.
  const reviews = [];
  for (const prompt of ["hold command", "approval"])
    reviews.push(await timed(root, prompt, at, [...agents("Check the notes", prompt), ...summary]));
  for (const id of reviews)
    await t.waitFor(
      () => assert.equal(flow(id).runs[0]?.steps[0]?.tasks[0]?.status, "succeeded"),
      slow,
    );
  // Two places are taken. The next step of each review needs four.
  const next = await schedule(root, Date.now() + 1000);
  await pause(3500);
  for (const id of reviews) {
    const [run] = flow(id).runs;
    assert.equal(run!.steps[0]!.status, "running");
    assert.equal(run!.queuedAt, undefined, "A working step must not join the line");
  }
  assert.ok(task(next).lastThreadId, "A working step must not hold back later work");
  for (const id of reviews) await cancel(id);

  // A finished step does join, and leaves once the next one fits.
  const large = await timed(root, "Large", Date.now() + 1000, [
    ...agents("Check the notes"),
    ...summary,
  ]);
  await waits(t, large);
  assert.equal(flow(large).runs[0]!.steps[0]!.status, "succeeded");
  await stop(busy);
  await stop(next);
  await starts(t, large, 5);
  assert.equal(flow(large).runs[0]!.queuedAt, undefined);
  await cancel(large);
});

test("an agent that waits for a decision frees its place for a workflow", async (t) => {
  await enableLab();
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 3000;
  const asking = await timed(root, "Asking", at, agents(...Array<string>(4).fill("approval")));
  const next = await timed(root, "Next", at + 100, agents(...hold(4)));
  await starts(t, asking, 4);
  await starts(t, next, 4);
  await cancel(asking);
  await cancel(next);
});

test("overdue work waits for a missing agent without blocking the line", async (t) => {
  await enableLab();
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 3000;
  const codex = agents("Check the notes").map((step) => ({
    ...step,
    run: { type: "agents" as const, agents: [{ provider: "codex", prompt: "Check the notes" }] },
  }));
  const missingTask = await schedule(root, at, { provider: "codex", prompt: "Check the notes" });
  const missingFlow = await timed(root, "Missing", at + 100, codex);
  const repair = await timed(root, "Change agent", at + 150, codex);
  const ready = await timed(root, "Ready", at + 200, agents("Check the notes"));
  await restartAfter(at + 300, { noCodex: true });
  await t.waitFor(() => assert.equal(flow(ready).runs[0]?.status, "succeeded"), slow);
  await pause(1500);
  assert.doesNotMatch(serverLog(), /Could not/, "Waiting for an agent must not fill the log");
  assert.equal(task(missingTask).lastThreadId, null);
  assert.equal(task(missingTask).enabled, true);
  assert.deepEqual(flow(missingFlow).runs, []);
  assert.equal(flow(missingFlow).enabled, true);
  assert.equal(flow(missingFlow).nextRunAt, at + 100);

  const edited: Workflow = await request({
    type: "editWorkflow",
    target: key(flow(repair)),
    definition: {
      name: "Change agent",
      trigger: { type: "schedule", timing: { type: "once", at: Date.now() + 60_000 } },
      steps: agents("Check the notes"),
    },
  });
  assert.equal(edited.enabled, false);
  assert.equal(edited.nextRunAt, null);
  await restartAfter(Date.now());
  await t.waitFor(() => assert.ok(task(missingTask).lastThreadId), slow);
  await starts(t, missingFlow, 1);
  assert.equal(flow(missingFlow).runs.length, 1);
  assert.deepEqual(flow(repair).runs, []);
  assert.equal(flow(repair).enabled, false);
  assert.deepEqual(flow(repair).definition, edited.definition);
});
