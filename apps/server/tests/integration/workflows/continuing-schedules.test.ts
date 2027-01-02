import { beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScheduleSpec } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  profileDir,
  request,
  requiredChat,
  thread,
  restartAfter,
} from "@tuki/testing/workspace-rpc";

useServer();

beforeEach(async () => {
  await request({ type: "preferences", changes: { labScheduledTasks: true } });
});

test("a continuing schedule waits behind people, keeps their draft and pauses on archive", async (t) => {
  const { root } = await request({ type: "projects" });
  const viewer = await connect();
  const threadId = await viewer.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  const { act } = thread(viewer, threadId);
  await act({ type: "selectThread" });
  const provider = "claude";
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).permissions.length, 1), {
    timeout: 15000,
  });
  await act({ type: "submit", text: "human follow-up" });
  await act({ type: "setDraft", draft: "unfinished draft" });
  const spec: ScheduleSpec = {
    name: "Follow up",
    root,
    provider,
    threadId,
    prompt: "scheduled follow-up",
    timing: { type: "once", at: Date.now() + 1500 },
  };
  const task = await request({ type: "createSchedule", spec });
  assert.equal(task.spec.threadId, threadId);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const second = await connect(threadId);
  assert.equal(second.views[0].schedules.find((s) => s.id === task.id)?.lastRunAt, null);
  const approval = requiredChat(viewer, threadId).permissions[0]!;
  await act({
    type: "respond",
    requestId: approval.requestId,
    optionId: "once",
  });
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: scheduled follow-up",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const fresh = (await connect(threadId)).views[0];
  assert.equal(fresh.threads[threadId]?.draft, "unfinished draft");
  assert.equal(fresh.threads[threadId]?.scheduleId, undefined);
  const scheduled = fresh.entries.changed.find(
    ([, e]) => e.type === "user" && e.text === "scheduled follow-up",
  )?.[1];
  assert.ok(scheduled);
  assert.ok(!("wakeId" in scheduled));
  assert.equal(fresh.schedules.find((s) => s.id === task.id)?.lastThreadId, threadId);
  assert.deepEqual(
    fresh.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
    ["approval", "human follow-up", "scheduled follow-up"],
  );
  const repeat = await request({
    type: "createSchedule",
    spec: { ...spec, timing: { type: "interval", minutes: 5 }, maxRuns: 2 },
  });
  const start = viewer.views.length;
  const first = await request({
    type: "runSchedule",
    id: repeat.id,
    revision: repeat.revision,
  });
  assert.equal(first.runCount, 1);
  await t.waitFor(
    () => {
      assert.equal(
        viewer.views
          .slice(start)
          .flatMap((v) => v.entries?.changed ?? [])
          .filter(([, e]) => e.type === "agent" && e.text === "Received: scheduled follow-up")
          .length,
        1,
      );
      assert.equal(requiredChat(viewer, threadId).status, "ready");
    },
    { timeout: 15000 },
  );
  await act({ type: "setArchived", archived: true });
  const paused = (await connect()).views[0].schedules.find((s) => s.id === repeat.id);
  assert.equal(paused?.enabled, false);
  assert.match(paused?.pauseReason ?? "", /archived/i);
});

test("automatic recovery never repeats a continuing scheduled approval", async (t) => {
  const { root } = await request({ type: "projects" });
  const viewer = await connect();
  const threadId = await viewer.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  const { act } = thread(viewer, threadId);
  await act({ type: "selectThread" });
  await request({ type: "preferences", changes: { autoResume: true } });
  t.after(async () => {
    await request({ type: "preferences", changes: { autoResume: false } });
  });
  await act({ type: "submit", text: "Start the review" });
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: Start the review",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const task = await request({
    type: "createSchedule",
    spec: {
      root,
      provider: "claude",
      threadId,
      name: "Review",
      prompt: "approval",
      timing: { type: "interval", minutes: 5 },
    },
  });
  const run = await request({ type: "runSchedule", id: task.id, revision: task.revision });
  await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).permissions.length, 1), {
    timeout: 15000,
  });
  await restartAfter(Date.now());
  const view = (await connect(threadId)).views[0];
  assert.equal(view.schedules.find((s) => s.id === task.id)?.revision, run.revision);
  assert.equal(view.threads[threadId]?.resumeId, undefined);
  assert.equal(view.chat.status, "idle");
  assert.deepEqual(view.chat.permissions, []);
  assert.deepEqual(
    view.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
    ["Start the review", "approval"],
  );
});

async function conversation(t: TestContext) {
  const { root } = await request({ type: "projects" });
  const viewer = await connect();
  const threadId = await viewer.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  const { act } = thread(viewer, threadId);
  await act({ type: "selectThread" });
  await act({ type: "submit", text: "Check the route" });
  // A streamed answer can arrive before the final save. Restarting then
  // correctly leaves an interrupted turn that the scheduler must not resume.
  using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"), { readOnly: true });
  const saved = db.prepare(
    `SELECT json_extract(threads.data, '$.running') AS running
     FROM threads JOIN entries ON entries.thread = threads.id
     WHERE threads.id = ? AND json_extract(entries.data, '$.type') = 'agent'
       AND json_extract(entries.data, '$.text') = ?`,
  );
  await t.waitFor(
    () => {
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: Check the route",
          ),
        ),
      );
      assert.equal(requiredChat(viewer, threadId).status, "ready");
      assert.equal(saved.get(threadId, "Received: Check the route")?.running, 0);
    },
    { timeout: 15000 },
  );
  return { root, viewer, threadId, act };
}

test("failed schedule writes preserve the prompt and protect a pending completion from another run", async (t) => {
  const { root, viewer, threadId, act } = await conversation(t);
  const spec: ScheduleSpec = {
    root,
    threadId,
    provider: "claude",
    name: "Review",
    prompt: "finish scheduled review",
    timing: { type: "interval", minutes: 5 },
    stopWhenDone: true,
  };
  const first = await request({ type: "createSchedule", spec });
  const second = await request({
    type: "createSchedule",
    spec: { ...spec, name: "Second", prompt: "Check again", stopWhenDone: false },
  });
  const run = ({ id, revision }: { id: string; revision: string }) =>
    request({ type: "runSchedule", id, revision });
  using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(
    "CREATE TRIGGER reject_run BEFORE UPDATE ON schedules BEGIN SELECT RAISE(ABORT,'write refused'); END",
  );
  try {
    await assert.rejects(run(first));
    const view = (await connect(threadId)).views[0];
    assert.deepEqual(
      view.schedules.find((s) => s.id === first.id),
      first,
    );
    assert.deepEqual(
      view.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
      ["Check the route"],
    );
  } finally {
    db.exec("DROP TRIGGER reject_run");
  }
  await run(first);
  await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).permissions.length, 1), {
    timeout: 15000,
  });
  db.exec(
    "CREATE TRIGGER reject_pause BEFORE UPDATE ON schedules WHEN json_extract(NEW.data,'$.enabled')=0 BEGIN SELECT RAISE(ABORT,'write refused'); END",
  );
  try {
    await act({
      type: "respond",
      requestId: requiredChat(viewer, threadId).permissions[0]!.requestId,
      optionId: "once",
    });
    await t.waitFor(
      () => {
        assert.equal(requiredChat(viewer, threadId).status, "ready");
        assert.ok(
          viewer.views.some((v) =>
            v.entries?.changed.some(
              ([, e]) => e.type === "agent" && e.text === '{"schedule":"done"}',
            ),
          ),
        );
      },
      { timeout: 15000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await assert.rejects(run(second), /Waiting for the conversation/);
  } finally {
    db.exec("DROP TRIGGER reject_pause");
  }
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) => v.schedules?.some((s) => s.id === first.id && !s.enabled)),
      ),
    { timeout: 15000 },
  );
  await run(second);
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: Check again",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const fresh = (await connect(threadId)).views[0];
  assert.deepEqual(
    fresh.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
    ["Check the route", spec.prompt, "Check again"],
  );
});

test("three missed intervals resume once and wait for background work in the original thread", async (t) => {
  const { root, threadId } = await conversation(t);
  const task = await request({
    type: "createSchedule",
    spec: {
      root,
      provider: "claude",
      threadId,
      name: "Route",
      prompt: "scheduled worker",
      timing: { type: "interval", minutes: 5 },
      maxRuns: 3,
    },
  });
  const minute = 60000;
  const missed = Date.now() - 11 * minute;
  await restartAfter(Date.now(), undefined, () => {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
    assert.equal(
      db
        .prepare("UPDATE schedules SET data=json_set(data,'$.nextRunAt',?) WHERE id=?")
        .run(BigInt(missed), task.id).changes,
      1,
    );
  });
  const observer = await connect(threadId);
  await t.waitFor(
    () => {
      assert.ok(
        observer.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === "Review started"),
        ),
      );
      assert.equal(requiredChat(observer, threadId).status, "ready");
    },
    { timeout: 20000 },
  );
  const run = (await connect(threadId)).views[0].schedules.find((s) => s.id === task.id)!;
  assert.equal(run.nextRunAt, missed + 15 * minute);
  assert.equal(run.runCount, 1);
  assert.equal(run.lastThreadId, threadId);
  await assert.rejects(
    request({ type: "runSchedule", id: task.id, revision: run.revision }),
    /still active/,
  );
  await t.waitFor(
    () =>
      assert.ok(
        observer.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "subagent" && e.state === "Idle"),
        ),
      ),
    { timeout: 15000 },
  );
  const fresh = (await connect(threadId)).views[0];
  assert.deepEqual(
    fresh.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
    ["Check the route", "scheduled worker"],
  );
  await request({ type: "deleteSchedule", id: task.id, revision: run.revision });
});

test("an end date pauses an interval even before its next occurrence", async (t) => {
  const { root } = await request({ type: "projects" });
  const task = await request({
    type: "createSchedule",
    spec: {
      name: "Until tomorrow",
      root,
      provider: "claude",
      prompt: "Review",
      timing: { type: "interval", minutes: 5 },
      endAt: Date.now() + 2500,
    },
  });
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) => v.schedules?.some((s) => s.id === task.id && !s.enabled)),
      ),
    { timeout: 15000 },
  );
  const paused = (await connect()).views[0].schedules.find((s) => s.id === task.id)!;
  assert.equal(paused.pauseReason, "End date reached.");
  assert.equal(paused.lastRunAt, null);
  assert.equal(paused.nextRunAt, null);
  await assert.rejects(
    request({ type: "runSchedule", id: task.id, revision: paused.revision }),
    /End date reached/,
  );
});

test("a run limit stops an interval and rejects stale and manual replays", async (t) => {
  const { root } = await request({ type: "projects" });
  const spec: ScheduleSpec = {
    name: "Count",
    root,
    provider: "claude",
    prompt: "Check",
    timing: { type: "interval", minutes: 5 },
    maxRuns: 1,
  };
  await assert.rejects(
    request({ type: "createSchedule", spec: { ...spec, maxRuns: 0 } }),
    /positive run count/,
  );
  await assert.rejects(
    request({
      type: "createSchedule",
      spec: { ...spec, endAt: Date.now() - 1 },
    }),
    /future end date/,
  );
  const task = await request({ type: "createSchedule", spec });
  const run = await request({
    type: "runSchedule",
    id: task.id,
    revision: task.revision,
  });
  assert.equal(run.enabled, false);
  assert.equal(run.nextRunAt, null);
  assert.equal(run.runCount, 1);
  assert.match(run.pauseReason ?? "", /limit/);
  await assert.rejects(
    request({ type: "runSchedule", id: task.id, revision: task.revision }),
    /changed/,
  );
  await assert.rejects(
    request({ type: "runSchedule", id: task.id, revision: run.revision }),
    /limit/,
  );
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) => v.threads?.[run.lastThreadId!]?.scheduleStatus === "completed"),
      ),
    { timeout: 15000 },
  );
});

test("an opted-in task stops on explicit completion even after a rename and pause", async (t) => {
  const { root } = await request({ type: "projects" });
  const task = await request({
    type: "createSchedule",
    spec: {
      root,
      provider: "claude",
      name: "Complete",
      prompt: "finish scheduled review",
      stopWhenDone: true,
      timing: { type: "interval", minutes: 5 },
    },
  });
  const run = await request({
    type: "runSchedule",
    id: task.id,
    revision: task.revision,
  });
  const viewer = await connect(run.lastThreadId!);
  await t.waitFor(
    () => assert.equal(requiredChat(viewer, run.lastThreadId!).permissions.length, 1),
    { timeout: 15000 },
  );
  const renamed = await request({
    type: "updateSchedule",
    id: run.id,
    revision: run.revision,
    spec: { ...task.spec, name: "Renamed" },
  });
  assert.notEqual(renamed.revision, run.revision);
  const paused = await request({
    type: "setScheduleEnabled",
    id: run.id,
    revision: renamed.revision,
    enabled: false,
  });
  await request({
    type: "setScheduleEnabled",
    id: run.id,
    revision: paused.revision,
    enabled: true,
  });
  const approval = requiredChat(viewer, run.lastThreadId!).permissions[0]!;
  await thread(viewer, run.lastThreadId!).act({
    type: "respond",
    requestId: approval.requestId,
    optionId: "once",
  });
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) =>
          v.schedules?.some(
            (s) =>
              s.id === run.id && !s.enabled && s.pauseReason === "The agent finished the task.",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const view = (await connect(run.lastThreadId!)).views[0];
  assert.ok(
    view.entries.changed.some(([, e]) => e.type === "user" && e.text === "finish scheduled review"),
  );
  assert.equal(view.threads[run.lastThreadId!]?.organization, undefined);
  assert.ok(
    view.entries.changed.some(([, e]) => e.type === "agent" && e.text === '{"schedule":"done"}'),
  );
});
