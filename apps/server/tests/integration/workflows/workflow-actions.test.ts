import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, type TestContext } from "node:test";
import type {
  ProjectAction,
  ProjectActionCommand,
  Workflow,
  WorkflowStatus,
  WorkflowStep,
  WorkflowTarget,
  WorkflowTrigger,
  WorkspaceCommand,
} from "@tuki/protocol";
import type { Entry } from "@tuki/client/core/model";
import {
  useServer,
  connect,
  primary,
  request,
  requestRaw,
  restartAfter,
  setupTarget,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

beforeEach(async () => {
  await request({ type: "preferences", changes: { labWorkflows: true } });
});

const key = ({ id, root, revision }: WorkflowTarget) => ({ id, root, revision });
const step = (id: string, actionId = id): WorkflowStep => ({
  id,
  run: { type: "projectAction", actionId },
});
const create = (
  root: string,
  steps: WorkflowStep[],
  trigger: WorkflowTrigger = { type: "manual" },
): Promise<Workflow> =>
  request({ type: "createWorkflow", root, definition: { name: "Check", trigger, steps } });
const run = (flow: WorkflowTarget): Promise<Workflow> =>
  request({ type: "runWorkflow", target: key(flow) });
function current(id: string, viewer = primary) {
  const flow = viewer.views.findLast((v) => v.workflows)?.workflows?.find((w) => w.id === id);
  assert.ok(flow, "expected workflow in the latest snapshot");
  return flow;
}
function latestRun(flow: Workflow) {
  const run = flow.runs[0];
  assert.ok(run, "expected a workflow run");
  return run;
}
function wait(t: TestContext, flow: WorkflowTarget, status: WorkflowStatus, viewer = primary) {
  return t.waitFor(
    () => {
      const value = current(flow.id, viewer);
      assert.equal(latestRun(value).status, status);
      return value;
    },
    { timeout: 20000 },
  );
}

function receiptState(entry: Entry) {
  if (!("delegatedRun" in entry)) return;
  const run = entry.delegatedRun;
  if (run && typeof run === "object" && "state" in run) return run.state;
}

// The socket fixture owns the disposable workspace and removes all its projects on exit.
type Action = Pick<ProjectAction, "id" | "label" | "command"> &
  Partial<Pick<ProjectAction, "hook" | "preview" | "resource">>;
async function project(t: TestContext, actions: Action[], useAlias = false) {
  const workspace = await request({ type: "projects" });
  const path = mkdtempSync(join(workspace.root, "action project "));
  const root = useAlias ? alias(path) : path;
  const configure = (actions: Action[]) =>
    writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions }));
  configure(actions);
  await request({ type: "addRoot", root });
  const threadId = await t.waitFor(() => {
    const selected = primary.views.find((v) => v.threads?.[v.selected]?.workspace === root);
    assert.ok(selected);
    return selected.selected;
  });
  const web = await connect(threadId, true);
  const catalog = <T extends ProjectActionCommand>(operation: T) =>
    web.request({ type: "projectActions", root, threadId, operation });
  async function trust(...ids: string[]) {
    let view = await catalog({ type: "inspect" });
    for (const id of ids) {
      view = await catalog({ type: "trust", revision: view.revision, id, trusted: true });
      assert.ok(view.trusted.includes(id));
    }
  }
  return { root, web, trust, configure, catalog };
}

const alias = (root: string) => [root, "..", basename(root)].join(sep);

for (const route of ["same path", "setup alias", "action alias", "nested project"]) {
  test("Session setup protects workflow and Project actions cleanup using " + route, async (t) => {
    const id = primary.views[0].selected;
    const editor = thread(await connect(id), id);
    const { root, catalog, trust } = await project(
      t,
      [
        { id: "check", label: "Check", command: "echo checked > checked" },
        { id: "clean", label: "Clean", hook: "cleanup", command: "echo cleaned > cleaned" },
      ],
      route === "action alias",
    );
    let folder = root;
    if (route === "nested project") folder = mkdtempSync(join(root, "nested "));
    if (route === "action alias") folder = realpathSync.native(root);
    if (route === "setup alias") folder = alias(root);
    if (route.endsWith("alias")) {
      assert.notEqual(folder, root);
      assert.equal(realpathSync.native(folder), realpathSync.native(root));
    }
    if (folder !== root) await request({ type: "addRoot", root: folder });
    await trust("check", "clean");
    const flow = await create(root, [step("check"), step("clean")]);
    const { revision } = await catalog({ type: "inspect" });
    await editor.act({
      type: "setSetup",
      target: await setupTarget(id),
      setup: { instructions: "", replace: false, directories: [folder] },
    });
    await run(flow);
    await t.waitFor(
      () =>
        assert.ok(
          ["succeeded", "failed", "interrupted"].includes(latestRun(current(flow.id)).status),
        ),
      { timeout: 20000 },
    );
    const stopped = current(flow.id);
    assert.equal(latestRun(stopped).status, "interrupted");
    assert.ok(existsSync(join(root, "checked")));
    assert.equal(existsSync(join(root, "cleaned")), false);
    await assert.rejects(
      catalog({ type: "run", id: "clean", revision, terminalId: crypto.randomUUID() }),
      /Session setup/,
    );
    const revoke = {
      type: "trust",
      id: "clean",
      revision,
      trusted: false,
    } satisfies ProjectActionCommand;
    const revoked = await catalog(revoke);
    assert.ok(!revoked.trusted.includes("clean"));
    await assert.rejects(
      catalog({ ...revoke, revision: revoked.revision, trusted: true }),
      /Session setup/,
    );
    await editor.act({ type: "clearSetup", target: await setupTarget(id) });
    await trust("clean");
    await run(stopped);
    await wait(t, flow, "succeeded");
    assert.ok(existsSync(join(root, "cleaned")));
  });
}

test("reviewed actions drain output, preserve exit codes and run only the matching branch", async (t) => {
  const { root, web, trust } = await project(t, [
    { id: "check", label: "Check", command: "node check.cjs", preview: "http://localhost:31234" },
    { id: "fail", label: "Fail", command: "exit 7" },
    { id: "report", label: "Report", command: "echo reported > report" },
  ]);
  // More than the terminal's bounded output channel can hold without a reader.
  writeFileSync(
    join(root, "check.cjs"),
    'require("node:fs").appendFileSync("calls", "once"); console.log("private-output".repeat(25000));',
  );
  await trust("check", "fail", "report");
  const flow = await create(root, [
    step("check"),
    step("fail"),
    step("skip", "check"),
    { ...step("report"), when: "failure" },
  ]);
  await run(flow);
  await assert.rejects(run(flow), /changed/i);
  const done = await wait(t, flow, "failed", web);
  assert.deepEqual(
    latestRun(done).steps.map((s) => [s.id, s.status, s.exitCode, s.tasks]),
    [
      ["check", "succeeded", 0, []],
      ["fail", "failed", 7, []],
      ["skip", "skipped", undefined, []],
      ["report", "succeeded", 0, []],
    ],
  );
  assert.equal(readFileSync(join(root, "calls"), "utf8"), "once");
  assert.ok(existsSync(join(root, "report")));
  assert.deepEqual(web.terminals, []);
  assert.deepEqual(primary.terminals, []);
  assert.doesNotMatch(JSON.stringify(web.views), /private-output|node check\.cjs|localhost:31234/);
  assert.deepEqual(current(flow.id, await connect()).runs, done.runs);
});

test("a reviewed action between agent groups preserves explicit inputs and keeps terminal output private", async (t) => {
  const { root, trust } = await project(t, [
    { id: "check", label: "Check", command: "echo private-terminal-text" },
  ]);
  await trust("check");
  const flow = await create(root, [
    {
      id: "reviews",
      run: {
        type: "agents",
        agents: ["first review", "second review"].map((prompt) => ({ provider: "claude", prompt })),
      },
    },
    step("check"),
    {
      id: "summary",
      run: {
        type: "agents",
        agents: [{ provider: "claude", prompt: "summarize", inputs: ["reviews"] }],
      },
    },
  ]);
  await run(flow);
  const done = await wait(t, flow, "succeeded");
  const [reviews, check, summary] = latestRun(done).steps;
  assert.ok(reviews && check && summary);
  assert.equal(reviews.tasks.length, 2);
  assert.equal(check.exitCode, 0);
  assert.equal(summary.tasks.length, 1);
  assert.ok(summary.tasks[0]);
  const view = (await connect(summary.tasks[0].threadId)).views[0];
  const reply = view.entries.changed.find(([, entry]) => entry.type === "agent")?.[1];
  assert.equal(reply?.type, "agent");
  assert.match(reply.text, /Received: summarize.*Received: first review.*Received: second review/s);
  assert.doesNotMatch(JSON.stringify(view), /private-terminal-text/);
});

test("an action waits for durable agent receipts and runs once when storage recovers", (t) =>
  checkReceiptFailure(t, false));

test("cancelling before the reply reaches storage cannot record an unconfirmed success", (t) =>
  checkReceiptFailure(t, true));

async function checkReceiptFailure(t: TestContext, cancelBeforeSave: boolean) {
  const db = new DatabaseSync(join((await request({ type: "projects" })).root, "tuki.sqlite3"));
  const { root, trust } = await project(t, [
    { id: "check", label: "Check", command: "node check.cjs" },
  ]);
  writeFileSync(join(root, "check.cjs"), 'require("node:fs").appendFileSync("proof", "once");');
  await trust("check");
  const flow = await create(root, [
    {
      id: "prepare",
      run: { type: "agents", agents: [{ provider: "claude", prompt: "prepare check" }] },
    },
    step("check"),
  ]);
  try {
    db.exec(`CREATE TRIGGER block_receipt BEFORE INSERT ON entries
      WHEN json_extract(NEW.data, '$.delegatedRun.state') = 'completed'
      BEGIN SELECT RAISE(FAIL, 'simulated receipt save failure'); END`);
    await run(flow);
    const { threadId } = await t.waitFor(
      () => {
        const task = latestRun(current(flow.id)).steps[0]?.tasks[0];
        assert.ok(task);
        return task;
      },
      { timeout: 10000 },
    );
    await t.waitFor(
      async () => {
        const child = (await connect(threadId)).views[0];
        assert.ok(child.entries.changed.some(([, e]) => receiptState(e) === "completed"));
      },
      { timeout: 10000, interval: 250 },
    );
    // Let another workflow advance through a full tick while the write is blocked.
    const other = await create(root, [
      { id: "wait", run: { type: "approval", question: "Continue?" } },
    ]);
    await run(other);
    await wait(t, other, "waiting");
    const saved = () =>
      db
        .prepare(
          "SELECT data FROM entries WHERE thread=? AND json_extract(data, '$.delegatedRun.state')='completed'",
        )
        .get(threadId);
    assert.equal(saved(), undefined);
    assert.equal(latestRun(current(flow.id)).steps.length, 1);
    assert.equal(existsSync(join(root, "proof")), false);
    if (cancelBeforeSave) {
      const before = current(flow.id);
      const cancelled: Workflow = await request({
        type: "cancelWorkflow",
        target: key(before),
        runId: latestRun(before).id,
      });
      assert.equal(latestRun(cancelled).status, "cancelled");
      assert.equal(latestRun(cancelled).steps[0]?.tasks[0]?.status, "interrupted");
      db.exec("DROP TRIGGER block_receipt");
      await restartAfter(0);
      assert.deepEqual(current(flow.id).runs, cancelled.runs);
      assert.ok(
        (await connect(threadId)).views[0].entries.changed.some(([, e]) => {
          const state = receiptState(e);
          return (
            state &&
            typeof state === "object" &&
            "interrupted" in state &&
            state.interrupted != null
          );
        }),
      );
      assert.equal(existsSync(join(root, "proof")), false);
      return;
    }
    db.exec("DROP TRIGGER block_receipt");
    const done = await wait(t, flow, "succeeded");
    const data = saved()?.data;
    assert.ok(typeof data === "string");
    const task = latestRun(done).steps[0]?.tasks[0];
    assert.ok(task);
    assert.equal(JSON.parse(data).delegatedRun.id, task.taskId);
    assert.equal(readFileSync(join(root, "proof"), "utf8"), "once");
  } finally {
    db.exec("DROP TRIGGER IF EXISTS block_receipt");
    db.close();
  }
}

test("action IDs cannot inject commands, borrow another project's trust or bypass a fresh review", async (t) => {
  const original = { id: "check", label: "Check", command: "echo original > proof" };
  const a = await project(t, [original]);
  const b = await project(t, [original]);
  await a.trust("check");
  for (const extra of [{ command: "echo forged > proof" }, { root: a.root }, { trusted: true }]) {
    await assert.rejects(
      requestRaw({
        type: "createWorkflow",
        root: b.root,
        definition: {
          name: "Check",
          trigger: { type: "manual" },
          steps: [{ id: "bad", run: { ...step("check").run, ...extra } }],
        },
      }),
      /unknown field/,
    );
  }
  const schedule: WorkflowTrigger = { type: "schedule", timing: { type: "interval", minutes: 60 } };
  const never: WorkflowStep = { ...step("never", "check"), when: "always" };
  const gate: WorkflowStep = { id: "review", run: { type: "approval", question: "Proceed?" } };
  const originalFlow = await create(a.root, [gate, step("check"), never], schedule);
  const enabled: Workflow = await request({
    type: "setWorkflowEnabled",
    target: key(originalFlow),
    enabled: true,
  });
  const untrusted = await create(b.root, [step("check"), never]);
  const unknown = await create(a.root, [step("missing"), never]);
  await Promise.all([run(untrusted), run(unknown), run(enabled)]);
  for (const flow of [untrusted, unknown]) {
    const stopped = await wait(t, flow, "interrupted");
    assert.equal(latestRun(stopped).steps.length, 1);
    assert.equal(latestRun(stopped).steps[0]?.status, "interrupted");
  }
  const waiting = await wait(t, enabled, "waiting", a.web);
  a.configure([{ ...original, command: "echo replaced > proof" }]);
  await a.web.request({
    type: "answerWorkflow",
    target: key(waiting),
    runId: latestRun(waiting).id,
    stepId: "review",
    approve: true,
  });
  const stopped = await wait(t, enabled, "interrupted");
  assert.deepEqual(
    latestRun(stopped).steps.map((s) => s.status),
    ["succeeded", "interrupted"],
  );
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.nextRunAt, null);
  for (const { root } of [a, b]) assert.equal(existsSync(join(root, "proof")), false);
});

test("cancel and restart preserve the exact action claim without replaying or advancing it", async (t) => {
  const hold =
    process.platform === "win32"
      ? "for ($i = 0; ($i -lt 600) -and !(Test-Path release); $i++) { Start-Sleep -Milliseconds 50 }"
      : 'i=0; while ! test -f release && test "$i" -lt 300; do sleep 0.1; i=$((i+1)); done';
  const { root, trust, web } = await project(t, [
    {
      id: "hold",
      label: "Hold",
      resource: "performance",
      command: `echo started >> claims; ${hold}`,
    },
    {
      id: "next",
      label: "Next",
      resource: "heavy",
      command: "echo unexpected > next",
    },
  ]);
  const claims = join(root, "claims");
  await trust("hold", "next");
  const flow = await create(root, [step("hold"), { ...step("next"), when: "always" }]);
  try {
    const waitForClaim = (runId: string, priorLength: number) =>
      t.waitFor(
        () => {
          const active = latestRun(current(flow.id, web));
          assert.equal(active.id, runId);
          assert.equal(active.steps[0]?.id, "hold");
          assert.equal(active.steps[0].status, "running");
          assert.ok(existsSync(claims) && readFileSync(claims).length > priorLength);
        },
        { timeout: 15000 },
      );
    const started = await run(flow);
    await waitForClaim(latestRun(started).id, 0);
    const queued = await run(await create(root, [step("next")]));
    const holding = { workflowId: flow.id, label: "Hold", running: true };
    const waiting = { workflowId: queued.id, label: "Next", running: false };
    // The scheduler sleeps for a full second before advancing the next workflow.
    const waitForJobs = (...expected: (typeof holding)[]) =>
      t.waitFor(
        () => {
          const jobs = web.views.findLast((v) => v.jobs)?.jobs;
          assert.deepEqual(
            jobs?.map(({ workflowId, label, running }) => ({ workflowId, label, running })),
            expected,
          );
        },
        { timeout: 15000 },
      );
    await waitForJobs(holding, waiting);
    const stopped = await web.request({
      type: "cancelWorkflow",
      target: key(current(queued.id, web)),
      runId: latestRun(queued).id,
    });
    await waitForJobs(holding);
    const first = current(flow.id, web);
    const before = readFileSync(claims);
    const cancel = {
      type: "cancelWorkflow",
      target: key(first),
      runId: latestRun(first).id,
    } satisfies WorkspaceCommand;
    const cancelled: Workflow = await web.request(cancel);
    assert.equal(latestRun(cancelled).status, "cancelled");
    assert.equal(latestRun(cancelled).steps[0]?.status, "cancelled");
    const next = await run(cancelled);
    await assert.rejects(web.request(cancel), /changed/i);
    await waitForClaim(latestRun(next).id, before.length);
    const recorded = readFileSync(claims);
    await run(stopped);
    await waitForJobs(holding, waiting);
    await restartAfter(0);
    assert.deepEqual(primary.views[0].jobs, []);
    assert.equal(latestRun(current(queued.id)).status, "interrupted");
    const saved = current(flow.id);
    assert.deepEqual(
      saved.runs.map((r) => [r.id, r.status, r.steps.length, r.steps[0]?.status]),
      [
        [latestRun(next).id, "interrupted", 1, "interrupted"],
        [cancel.runId, "cancelled", 1, "cancelled"],
      ],
    );
    await restartAfter(0);
    assert.deepEqual(current(flow.id).runs, saved.runs);
    assert.deepEqual(readFileSync(claims), recorded);
    assert.equal(existsSync(join(root, "next")), false);
  } finally {
    writeFileSync(join(root, "release"), "");
  }
});

test("an unattended action survives a restart and a commit until its approved definition or branch changes", async (t) => {
  const action = { id: "check", label: "Check", command: "echo ran >> proof" };
  const { root, web, configure, catalog } = await project(t, [
    action,
    { id: "other", label: "Other", command: "echo other >> proof" },
  ]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [name, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgSign", "false"],
    ["core.hooksPath", join(root, "disabled")],
  ] as const)
    git("config", name, value);
  git("commit", "--allow-empty", "-qm", "base");
  const lines = () => {
    if (!existsSync(join(root, "proof"))) return 0;
    const text = readFileSync(join(root, "proof")).toString().replaceAll("\0", "");
    return text.match(/ran/g)?.length ?? 0;
  };
  const allow = (revision: string, id = "check", allowed = true) => ({
    type: "unattended" as const,
    revision,
    id,
    allowed,
  });
  const operation = <T extends ProjectActionCommand>(operation: T, client = primary) =>
    client.request({
      type: "projectActions",
      root,
      threadId: web.views[0].selected,
      operation,
    });

  let view = await catalog({ type: "inspect" });
  await assert.rejects(catalog(allow(view.revision)), /review/i);
  view = await catalog({ type: "trust", revision: view.revision, id: "check", trusted: true });
  assert.deepEqual(view.unattended, []);
  const stale = view.revision;
  view = await catalog(allow(view.revision));
  assert.deepEqual(view.unattended, ["check"]);
  await assert.rejects(catalog(allow(stale, "check", false)), /changed/i);

  const steps = [step("check")];
  const schedule: WorkflowTrigger = { type: "schedule", timing: { type: "interval", minutes: 60 } };
  let flow = await create(root, steps, schedule);
  flow = await request({ type: "setWorkflowEnabled", target: key(flow), enabled: true });
  git("add", "tuki.json");
  git("commit", "-qm", "ordinary work");
  await restartAfter(0);
  const threadId = web.views[0].selected;
  const viewer = await connect(threadId);
  view = await operation({ type: "inspect" }, viewer);
  // Only the workflow permission persists. A person still reviews before running it by hand.
  assert.deepEqual(view.trusted, []);
  assert.deepEqual(view.unattended, ["check"]);
  assert.doesNotMatch(JSON.stringify(viewer.views[0].preferences), /unattended/i);
  await assert.rejects(
    operation(
      { type: "run", revision: view.revision, id: "check", terminalId: crypto.randomUUID() },
      viewer,
    ),
    /review/i,
  );
  assert.equal(lines(), 0);
  const settle = async (target: Workflow, status: WorkflowStatus) => {
    const { id } = latestRun(await run(target));
    const value = await t.waitFor(
      () => {
        const value = current(target.id);
        assert.equal(latestRun(value).id, id, "Waiting for the requested unattended run");
        assert.notEqual(
          latestRun(value).status,
          "running",
          "Unattended step still active: " + latestRun(value).steps[0]?.status,
        );
        return value;
      },
      { timeout: 20000 },
    );
    assert.equal(
      latestRun(value).status,
      status,
      "An unattended approval covers only the reviewed command",
    );
    return value;
  };
  await settle(current(flow.id), "succeeded");
  assert.equal(lines(), 1);
  // The approval exists for runs that nobody starts.
  const timed = await create(root, steps, {
    type: "schedule",
    timing: { type: "once", at: Date.now() + 1500 },
  });
  const scheduled = await request({
    type: "setWorkflowEnabled",
    target: key(timed),
    enabled: true,
  });
  assert.ok(scheduled.enabled && scheduled.nextRunAt, "Expected an armed one-time schedule");
  await t.waitFor(
    () => {
      const observed = current(timed.id);
      assert.ok(
        observed.runs.length,
        "Waiting for scheduled action, enabled=" + observed.enabled + ", due=" + observed.nextRunAt,
      );
    },
    { timeout: 20000 },
  );
  const fired = await wait(t, timed, "succeeded");
  assert.equal(latestRun(fired).source, "Scheduled");
  assert.equal(lines(), 2);

  // Changing another action leaves this one approved.
  configure([action, { id: "other", label: "Other", command: "echo changed" }]);
  await settle(current(flow.id), "succeeded");
  assert.equal(lines(), 3);

  async function refused(reason: RegExp) {
    let paused = current(flow.id);
    if (!paused.enabled)
      paused = await request({ type: "setWorkflowEnabled", target: key(paused), enabled: true });
    assert.equal(paused.paused, undefined);
    const before = lines();
    const stopped = await settle(paused, "interrupted");
    assert.equal(lines(), before);
    assert.equal(stopped.enabled, false);
    assert.match(stopped.paused ?? "", reason);
    assert.equal(latestRun(stopped).steps[0]?.message, stopped.paused);
    return stopped;
  }
  configure([{ ...action, command: "echo ran twice >> proof" }]);
  await refused(/Check.*changed.*Allow unattended runs/s);
  configure([action]);
  git("switch", "-q", "-c", "topic");
  await refused(/changed/);
  // The approval stays visible, so someone can end it without returning to its branch.
  view = await operation({ type: "inspect" }, viewer);
  assert.deepEqual([view.unattended, view.unattendedChanged], [[], ["check"]]);
  for (const text of ['{"actions":[]}', "{"]) {
    writeFileSync(join(root, "tuki.json"), text);
    view = await operation({ type: "inspect" }, viewer);
    assert.deepEqual(
      [view.shared, view.unattended, view.unattendedChanged],
      [[], [], ["check"]],
      "An approval must stay visible while its action is missing or unreadable",
    );
  }
  git("restore", "tuki.json");
  git("switch", "-q", "main");
  configure([action]);
  view = await operation({ type: "inspect" }, viewer);
  assert.deepEqual([view.unattended, view.unattendedChanged], [["check"], []]);
  // A folder that shares the repository and the command needs its own approval.
  const linked = `${root} linked`;
  git("worktree", "add", "-q", "--force", linked, "main");
  await request({ type: "addRoot", root: linked });
  const elsewhere = await create(linked, steps);
  await run(elsewhere);
  const refusal = await wait(t, elsewhere, "interrupted");
  assert.match(latestRun(refusal).steps[0]?.message ?? "", /needs your approval/);
  assert.equal(existsSync(join(linked, "proof")), false);
  git("switch", "-q", "topic");
  // The action can also be ended where this checkout no longer lists it.
  configure([]);
  view = await operation({ type: "inspect" }, viewer);
  assert.deepEqual([view.shared, view.unattendedChanged], [[], ["check"]]);
  view = await operation(allow(view.revision, "check", false), viewer);
  assert.deepEqual([view.unattended, view.unattendedChanged], [[], []]);
  configure([action]);
  git("switch", "-q", "--ignore-other-worktrees", "main");
  view = await operation({ type: "inspect" }, viewer);
  assert.deepEqual(view.unattended, []);
  const paused = await refused(/Check.*Allow unattended runs/s);
  // The reason survives a restart and one viewer can dismiss it for everyone.
  await restartAfter(0);
  assert.equal(current(flow.id).paused, paused.paused);
  const dismissed: Workflow = await request({
    type: "setWorkflowEnabled",
    target: key(current(flow.id)),
    enabled: false,
  });
  assert.equal(dismissed.paused, undefined);
  assert.equal(dismissed.enabled, false);
});

test("a waiting run follows its approval when someone widens or ends it", async (t) => {
  const { root, trust, catalog } = await project(t, [
    {
      id: "hold",
      label: "Hold",
      resource: "performance",
      command: 'node -e "setTimeout(Boolean,60000)"',
    },
    { id: "next", label: "Next", resource: "heavy", command: "echo ran > proof" },
  ]);
  await trust("hold", "next");
  const allow = async () => {
    const { revision } = await catalog({ type: "inspect" });
    return catalog({ type: "unattended", revision, id: "next", allowed: true });
  };
  const jobs = () =>
    primary.views
      .findLast((v) => v.jobs)
      ?.jobs?.filter((job) => !job.running)
      .map((job) => job.label);
  const waiting = async (trusted: () => Promise<unknown>) => {
    const holder = await run(await create(root, [step("hold")]));
    await t.waitFor(() => assert.equal(primary.views.findLast((v) => v.jobs)?.jobs?.length, 1), {
      timeout: 15000,
    });
    await trusted();
    const flow = await create(root, [step("next")]);
    await run(flow);
    await t.waitFor(() => assert.deepEqual(jobs(), ["Next"]), { timeout: 15000 });
    return { holder, flow };
  };
  const release = async (holder: Workflow) => {
    const held = current(holder.id);
    assert.equal(latestRun(held).status, "running");
    await request({ type: "cancelWorkflow", target: key(held), runId: latestRun(held).id });
  };
  // Allowing more than the run needs must leave its first approval valid.
  const widened = await waiting(async () => {});
  assert.deepEqual((await allow()).unattended, ["next"]);
  await release(widened.holder);
  const finished = await t.waitFor(
    () => {
      const flow = current(widened.flow.id);
      assert.notEqual(latestRun(flow).status, "running");
      return flow;
    },
    { timeout: 15000 },
  );
  assert.equal(
    latestRun(finished).status,
    "succeeded",
    "Allowing more must not cancel a waiting run",
  );
  assert.ok(existsSync(join(root, "proof")));
  rmSync(join(root, "proof"));
  for (const [end, reason] of [
    ["stop", /approval for ‘Next’ changed before it could start/],
    ["revoke", /‘Next’ needs your approval/],
  ] as const) {
    const { holder, flow } = await waiting(async () =>
      assert.deepEqual((await allow()).unattended, ["next"]),
    );
    const { revision } = await catalog({ type: "inspect" });
    const ended = await catalog(
      end === "stop"
        ? { type: "unattended", revision, id: "next", allowed: false }
        : { type: "trust", revision, id: "next", trusted: false },
    );
    assert.deepEqual(ended.unattended, [], "Revoking trust must end the wider approval too");
    await release(holder);
    const stopped = await wait(t, flow, "interrupted");
    assert.match(latestRun(stopped).steps[0]?.message ?? "", reason);
  }
  assert.equal(existsSync(join(root, "proof")), false);
});

test("a workflow interrupted by a restart explains its pause until someone resumes it", async (t) => {
  const { root, trust } = await project(t, [
    { id: "hold", label: "Hold", command: 'node -e "setTimeout(Boolean,60000)"' },
  ]);
  await trust("hold");
  const manual = await create(root, [step("hold")]);
  const schedule: WorkflowTrigger = { type: "schedule", timing: { type: "interval", minutes: 60 } };
  const created = await create(root, [step("hold")], schedule);
  const enabled: Workflow = await request({
    type: "setWorkflowEnabled",
    target: key(created),
    enabled: true,
  });
  await run(enabled);
  await run(manual);
  // Its only occurrence turns the trigger off before the step starts.
  const once = await create(root, [step("hold")], {
    type: "schedule",
    timing: { type: "once", at: Date.now() + 1500 },
  });
  await request({ type: "setWorkflowEnabled", target: key(once), enabled: true });
  await t.waitFor(() => assert.ok(current(once.id).runs.length), { timeout: 15000 });
  // Someone turns this one off while it runs.
  const off = await create(root, [step("hold")], schedule);
  await run(await request({ type: "setWorkflowEnabled", target: key(off), enabled: true }));
  for (const flow of [enabled, manual, once, off])
    await t.waitFor(() => assert.equal(latestRun(current(flow.id)).steps[0]?.status, "running"), {
      timeout: 15000,
    });
  await request({ type: "setWorkflowEnabled", target: key(current(off.id)), enabled: false });
  await restartAfter(0);
  assert.equal(current(off.id).paused, undefined, "A person already turned this trigger off");
  assert.equal(latestRun(current(off.id)).status, "interrupted");
  assert.match(current(once.id).paused ?? "", /restarted/);
  const stopped = current(enabled.id);
  assert.equal(stopped.enabled, false);
  assert.match(stopped.paused ?? "", /restarted/);
  assert.equal(latestRun(stopped).steps[0]?.message, stopped.paused);
  // Nothing was automatic here, so nothing is paused.
  assert.equal(current(manual.id).paused, undefined);
  assert.equal(latestRun(current(manual.id)).status, "interrupted");
  const resumed: Workflow = await request({
    type: "setWorkflowEnabled",
    target: key(stopped),
    enabled: true,
  });
  assert.equal(resumed.paused, undefined);
  assert.ok(resumed.nextRunAt);
});
