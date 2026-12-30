import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { peersDir } from "@tuki/testing/paths";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { ScheduleSpec, ScheduledTask } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  request,
  requiredChat,
  restartAfter,
  upgradeFromBeforeLab,
  type RpcClient,
  type View,
} from "@tuki/testing/workspace-rpc";

useServer();

beforeEach(async () => {
  await request({ type: "preferences", changes: { labScheduledTasks: true } });
});

test("turning off Scheduled tasks hides and pauses tasks but leaves an active thread controllable", async (t) => {
  const { root } = await request({ type: "projects" });
  const spec: ScheduleSpec = {
    root,
    name: "Review",
    provider: "claude",
    prompt: "approval",
    timing: { type: "interval", minutes: 30 },
  };
  const { id, revision } = await request({ type: "createSchedule", spec });
  const running = await request({ type: "runSchedule", id, revision });
  const threadId = running.lastThreadId;
  assert.ok(threadId);
  const web = await connect(threadId, true);
  assert.deepEqual(web.views[0].schedules, [running]);
  await t.waitFor(() => assert.equal(requiredChat(web, threadId).permissions.length, 1), {
    timeout: 15000,
  });

  await request({ type: "preferences", changes: { labScheduledTasks: false } });
  await t.waitFor(() => assert.deepEqual(web.views.findLast((v) => v.schedules)?.schedules, []));
  const hidden = (await connect(threadId)).views[0];
  assert.deepEqual(hidden.schedules, []);
  assert.equal(hidden.chat.permissions.length, 1);
  const disabled = /Turn on Scheduled tasks in Settings/;
  const key = { id, revision: running.revision };
  await assert.rejects(web.request({ type: "createSchedule", spec }), disabled);
  await assert.rejects(web.request({ type: "runSchedule", ...key }), disabled);
  await assert.rejects(web.request({ type: "deleteSchedule", ...key }), disabled);
  await web.request({ type: "thread", threadId, action: { type: "stop" } });
  await t.waitFor(
    () => assert.ok(web.views.some((v) => v.threads?.[threadId]?.scheduleStatus === "stopped")),
    { timeout: 15000 },
  );

  await web.request({ type: "preferences", changes: { labScheduledTasks: true } });
  const restored = (await connect()).views[0];
  const paused = restored.schedules[0];
  assert.ok(paused);
  assert.notEqual(paused.revision, running.revision);
  const { editRevision, ...lastRun } = running;
  assert.equal(editRevision, revision);
  assert.deepEqual(restored.schedules, [
    { ...lastRun, enabled: false, nextRunAt: null, revision: paused.revision },
  ]);
  assert.equal(restored.threads[threadId]?.scheduleStatus, "stopped");
  await assert.rejects(web.request({ type: "runSchedule", ...key }), /changed/);
  await request({ type: "deleteSchedule", id, revision: paused.revision });
});

test("a scheduled adapter survives its foreground reply until an uncancellable child is idle", async (t) => {
  const { root } = await request({ type: "projects" });
  const { id, revision } = await request({
    type: "createSchedule",
    spec: {
      name: "Background task",
      root,
      provider: "claude",
      prompt: "scheduled worker",
      timing: { type: "interval", minutes: 10 },
    },
  });
  const task: ScheduledTask = await request({ type: "runSchedule", id, revision });
  const threadId = task.lastThreadId;
  assert.ok(threadId);
  const viewer = await connect(threadId);
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === "Review started"),
        ),
      ),
    { timeout: 15000 },
  );
  await t.waitFor(
    () =>
      assert.ok(viewer.views.some((v) => v.threads?.[threadId]?.scheduleStatus === "completed")),
    { timeout: 15000 },
  );
  await assert.rejects(
    request({ type: "runSchedule", id, revision: task.revision }),
    /still active/,
  );
  await assert.rejects(
    viewer.request({
      type: "thread",
      threadId,
      action: {
        type: "deleteThread",
        review: (await viewer.request({ type: "threadImpact", threadId })).review,
      },
    }),
    /before archiving/,
  );
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "subagent" && e.state === "Idle"),
        ),
      ),
    { timeout: 15000 },
  );
  assert.equal(requiredChat(viewer, threadId).status, "idle");
  await request({ type: "deleteSchedule", id, revision: task.revision });
});

test("schedules belong to the server, never replay a stale run and keep viewer selection", async (t) => {
  const second = await connect();
  const { root } = await request({ type: "projects" });
  const initial = primary.views[0].selected;
  const spec: ScheduleSpec = {
    root,
    name: "Daily check",
    prompt: "inspect changes",
    provider: "claude",
    timing: { type: "interval", minutes: 30 },
  };
  const create = (spec: ScheduleSpec): Promise<ScheduledTask> =>
    request({ type: "createSchedule", spec });
  const key = ({ id, revision }: ScheduledTask) => ({ id, revision });
  const wait = (client: RpcClient, pred: (view: View) => boolean | undefined) =>
    t.waitFor(() => assert.ok(client.views.some(pred)), { timeout: 15000 });
  await assert.rejects(create({ ...spec, timing: { type: "interval", minutes: 0 } }), /interval/i);
  await assert.rejects(create({ ...spec, root: "not an open project" }), /Open this folder/);
  const task = await create(spec);
  assert.ok(task.nextRunAt !== null && task.nextRunAt > Date.now());
  await wait(second, (v) =>
    v.schedules?.some((s) => s.id === task.id && s.spec.prompt === spec.prompt),
  );
  const paused: ScheduledTask = await request({
    type: "setScheduleEnabled",
    ...key(task),
    enabled: false,
  });
  await assert.rejects(second.request({ type: "runSchedule", ...key(task) }), /changed/);
  const edited: ScheduledTask = await request({
    type: "updateSchedule",
    ...key(paused),
    spec: { ...spec, prompt: "edited check" },
  });
  assert.equal(edited.enabled, false);
  const run = { type: "runSchedule", ...key(edited) } as const;
  const launched: ScheduledTask = await second.request(run);
  await assert.rejects(request(run), /changed/);
  assert.ok(launched.lastThreadId);
  const opened = await connect(launched.lastThreadId);
  await wait(opened, (v) =>
    v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === "Received: edited check"),
  );
  assert.ok(primary.views.every((v) => v.selected === initial));
  const current = (await connect()).views[0];
  assert.equal(current.schedules.length, 1);
  assert.equal(current.schedules[0]?.enabled, false);
  assert.equal(current.threads[launched.lastThreadId]?.scheduleStartedAt, launched.lastRunAt);
  assert.equal(Object.values(current.threads).filter((t) => t.scheduleId === task.id).length, 1);
  const update = {
    type: "updateSchedule",
    ...key(edited),
    spec: { ...spec, prompt: "while running" },
  } as const;
  const saved: ScheduledTask = await request(update);
  assert.equal(saved.lastRunAt, launched.lastRunAt);
  assert.equal(saved.lastThreadId, launched.lastThreadId);
  assert.equal(saved.nextRunAt, launched.nextRunAt);
  assert.equal(saved.enabled, false);
  await assert.rejects(second.request({ ...update, spec }), /changed/);
  assert.equal((await connect()).views[0].schedules[0]?.spec.prompt, "while running");
  await request({ type: "deleteSchedule", ...key(saved) });
  await assert.rejects(second.request(run), /no longer exists/);
  await wait(second, (v) => v.schedules?.length === 0 && second.views.indexOf(v) > 0);
  assert.ok((await connect()).views[0].threads[launched.lastThreadId]);
});

test("a one-time task fires automatically without replacing the user's draft", async (t) => {
  const { root } = await request({ type: "projects" });
  const threadId = primary.views[0].selected;
  await request({ type: "thread", threadId, action: { type: "setDraft", draft: "keep this" } });
  const task = await request({
    type: "createSchedule",
    spec: {
      name: "Once",
      root,
      prompt: "one shot",
      provider: "claude",
      timing: { type: "once", at: Date.now() + 1500 },
    },
  });
  const result = await t.waitFor(
    () => {
      const taskRun = primary.views
        .flatMap((v) => v.schedules ?? [])
        .find((s) => s.id === task.id && s.lastThreadId);
      assert.ok(taskRun);
      return taskRun;
    },
    { timeout: 15000 },
  );
  assert.equal(result.enabled, false);
  assert.equal(result.nextRunAt, null);
  const reopened = await connect(threadId);
  assert.equal(reopened.views[0].threads[threadId]?.draft, "keep this");
  const runThreadId = result.lastThreadId;
  assert.ok(runThreadId);
  const run = await connect(runThreadId);
  await t.waitFor(
    () =>
      assert.ok(
        run.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === "Received: one shot"),
        ),
      ),
    { timeout: 15000 },
  );
  await t.waitFor(() =>
    assert.ok(run.views.some((v) => v.threads?.[runThreadId]?.scheduleStatus === "completed")),
  );
  assert.equal(requiredChat(run, runThreadId).status, "idle");
});

test("a pending approval blocks overlapping runs and a stop releases the schedule", async (t) => {
  const { root } = await request({ type: "projects" });
  const task = await request({
    type: "createSchedule",
    spec: {
      name: "Review",
      root,
      provider: "claude",
      prompt: "approval",
      timing: { type: "interval", minutes: 10 },
    },
  });
  const run = ({ id, revision }: ScheduledTask): Promise<ScheduledTask> =>
    request({ type: "runSchedule", id, revision });
  const first = await run(task);
  const firstId = first.lastThreadId;
  assert.ok(firstId);
  const viewer = await connect(firstId);
  await t.waitFor(() => assert.ok(viewer.views.some((v) => v.chat?.permissions.length === 1)), {
    timeout: 15000,
  });
  await assert.rejects(run(first), /still active/);
  await viewer.request({ type: "thread", threadId: firstId, action: { type: "stop" } });
  await t.waitFor(
    () => assert.ok(viewer.views.some((v) => v.threads?.[firstId]?.scheduleStatus === "stopped")),
    { timeout: 15000 },
  );
  const second = await run(first);
  assert.ok(second.lastThreadId);
  assert.notEqual(second.lastThreadId, firstId);
  await request({ type: "deleteSchedule", id: second.id, revision: second.revision });
  const stopped = await connect(second.lastThreadId);
  await t.waitFor(() => assert.ok(stopped.views.some((v) => v.chat?.permissions.length === 1)), {
    timeout: 15000,
  });
  await stopped.request({
    type: "thread",
    threadId: second.lastThreadId,
    action: { type: "stop" },
  });
});

test("missed tasks start four at a time in due order while a decision frees its slot", async (t) => {
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 5000;
  const names: string[] = [];
  for (let i = 0; i < 7; i++) {
    const { id } = await request({
      type: "createSchedule",
      spec: {
        name: "Task " + i,
        root,
        provider: "claude",
        // The second task asks for a decision. The others keep working until stopped.
        prompt: i === 1 ? "approval" : "hold command",
        // Creation order is the reverse of the due order.
        timing: { type: "once", at: at - i * 100 },
      },
    });
    names.push(id);
  }
  names.reverse();
  await restartAfter(at);
  const tasks = () => {
    const current = primary.views.findLast((v) => v.schedules)?.schedules ?? [];
    return names.map((id) => current.find((task) => task.id === id));
  };
  const started = () => tasks().map((task) => !!task?.lastThreadId);
  // The approval is the sixth in due order, so four working tasks fill every slot first.
  await t.waitFor(() => assert.ok(started().filter(Boolean).length >= 4), { timeout: 15000 });
  // Several timer ticks must not start the rest.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.deepEqual(
    started(),
    [true, true, true, true, false, false, false],
    "Only four scheduled tasks may work at once",
  );
  await t.waitFor(
    async () => {
      const { threads } = (await connect()).views[0];
      const running = tasks().filter((task) => threads[task?.lastThreadId ?? ""]?.running);
      assert.equal(running.length, 4);
    },
    { timeout: 15000 },
  );
  const stop = async (index: number) => {
    const threadId = tasks()[index]?.lastThreadId;
    assert.ok(threadId);
    await request({ type: "thread", threadId, action: { type: "stop" } });
  };
  await stop(0);
  await t.waitFor(() => assert.deepEqual(started(), [true, true, true, true, true, false, false]), {
    timeout: 15000,
  });
  await stop(1);
  // The sixth task waits for a decision, which lets the last one start.
  await t.waitFor(() => assert.deepEqual(started(), Array(7).fill(true)), { timeout: 15000 });
  for (const index of [2, 3, 4, 5, 6]) await stop(index);

  // A message sent after a run belongs to a person and holds no place.
  const followUps = [0, 2, 3, 4].map((index) => tasks()[index]!.lastThreadId!);
  // A message sent while a stop is still finishing stays in the paused queue.
  await t.waitFor(
    async () => {
      const { threads } = (await connect()).views[0];
      for (const id of followUps) assert.equal(threads[id]?.scheduleStatus, "stopped");
    },
    { timeout: 15000 },
  );
  for (const threadId of followUps)
    await request({ type: "thread", threadId, action: { type: "submit", text: "hold command" } });
  await t.waitFor(
    async () => {
      const { threads } = (await connect()).views[0];
      for (const id of followUps) assert.equal(threads[id]?.running, true);
    },
    { timeout: 15000 },
  );
  const { id } = await request({
    type: "createSchedule",
    spec: {
      name: "Later task",
      root,
      provider: "claude",
      prompt: "hold command",
      timing: { type: "once", at: Date.now() + 1500 },
    },
  });
  const later = () =>
    primary.views.findLast((v) => v.schedules)?.schedules?.find((task) => task.id === id);
  await t.waitFor(() => assert.ok(later()?.lastThreadId), { timeout: 15000 }).catch(() => {});
  const threadId = later()?.lastThreadId;
  assert.ok(threadId, "Follow-up messages must not delay scheduled tasks");
  for (const target of [threadId, ...followUps])
    await request({ type: "thread", threadId: target, action: { type: "stop" } });
});

test("restart runs a missed occurrence once and never replays its interrupted approval", async (t) => {
  const { root } = await request({ type: "projects" });
  const at = Date.now() + 2000;
  const { id } = await request({
    type: "createSchedule",
    spec: {
      name: "While away",
      root,
      provider: "claude",
      prompt: "approval",
      timing: { type: "once", at },
    },
  });
  await restartAfter(at);
  const current = () => {
    const schedule = primary.views
      .findLast((v) => v.schedules)
      ?.schedules?.find((s) => s.id === id);
    assert.ok(schedule);
    return schedule;
  };
  assert.equal(current().lastThreadId, null);
  const threadId = await t.waitFor(
    () => {
      const id = current().lastThreadId;
      assert.ok(id);
      return id;
    },
    { timeout: 15000 },
  );
  const running = await connect(threadId);
  await t.waitFor(() => assert.ok(running.views.some((v) => v.chat?.permissions.length === 1)), {
    timeout: 15000,
  });
  assert.equal(current().enabled, false);
  const revision = current().revision;
  await upgradeFromBeforeLab();
  assert.equal(primary.views[0].preferences.labScheduledTasks, true);
  assert.equal(current().revision, revision);
  assert.equal(current().lastThreadId, threadId);
  assert.equal(current().nextRunAt, null);
  const restored = (await connect(threadId)).views[0];
  assert.equal(restored.threads[threadId]?.scheduleStatus, "interrupted");
  assert.equal(restored.chat.status, "idle");
  assert.deepEqual(restored.chat.permissions, []);
  assert.equal(
    restored.entries.changed.filter(([, e]) => e.type === "user" && e.text === "approval").length,
    1,
  );
  assert.equal(Object.values(restored.threads).filter((v) => v.scheduleId === id).length, 1);
});

test("scheduled runs confirm the saved model before dispatch and fail unsent on refusal", async (t) => {
  const { root } = await request({ type: "projects" });
  const log = join(root, "requests.jsonl");
  for (const [scenario, model] of [
    ["queued", "plus"],
    ["rejected", "plus"],
    ["unconfirmed", "plus"],
    ["queued", "removed"],
  ] as const) {
    const provider = "registry-" + randomUUID();
    await request({
      type: "saveAgent",
      revision: null,
      id: provider,
      agent: {
        name: "Scheduled review",
        enabled: true,
        version: "1",
        command: [process.execPath, join(peersDir, "session-options.ts"), "v2-" + scenario],
        env: {},
      },
    });
    writeFileSync(log, "");
    const spec: ScheduleSpec = {
      root,
      name: "Review changes",
      provider,
      model,
      prompt: "Review notes",
      timing: { type: "interval", minutes: 60 },
    };
    const task = await request({ type: "createSchedule", spec });
    assert.equal(task.spec.model, model);
    const run = await request({ type: "runSchedule", id: task.id, revision: task.revision });
    const id = run.lastThreadId!;
    const success = scenario === "queued" && model === "plus";
    await t.waitFor(
      async () =>
        assert.equal(
          (await connect(id)).views[0].threads[id]?.scheduleStatus,
          success ? "completed" : "failed",
        ),
      { timeout: 15000, interval: 150 },
    );
    const trace = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      trace.map((row) => row.method),
      [
        "session/new",
        ...(model === "plus" ? ["session/set_config_option"] : []),
        ...(success ? ["session/prompt"] : []),
      ],
    );
    if (model === "plus") assert.equal(trace[1].params.value, model);
    if (success) assert.equal(trace[2].params.prompt[0].text, spec.prompt);
    const saved = (await connect(id)).views[0];
    assert.deepEqual(saved.outbox.queue, []);
    assert.equal(
      saved.entries.changed.some(([, e]) => e.type === "user"),
      success,
    );
    await request({ type: "deleteSchedule", id: task.id, revision: run.revision });
  }
});
