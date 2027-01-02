import type { ProjectActionCommand } from "@tuki/protocol";
import { test } from "node:test";
import assert from "node:assert/strict";
import { basename, join, sep } from "node:path";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import {
  useServer,
  backup as runBackup,
  connect,
  primary,
  request,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

test("a live workspace exports a reviewed, isolated copy for desktop and web", async (t) => {
  const { root } = await request({ type: "projects" });
  const backup = (...args: string[]) => runBackup(root, ...args);
  const id = primary.views[0].selected;
  const { act, access, call } = thread(primary, id);
  const web = await connect(id, true);
  const alias = [root, "..", basename(root)].join(sep);
  await (await connect(id)).request({ type: "addRoot", root: alias });
  await assert.rejects(web.requestRaw({ type: "backup", file: root }), /Invalid workspace command/);
  await request({
    type: "preferences",
    changes: {
      fontSize: 19,
      autoResume: false,
      openLinksExternally: true,
      labScheduledTasks: true,
    },
  });
  const promptSuggestions = { mode: "model", provider: "codex", model: "example-mini" } as const;
  await request({ type: "preferences", changes: { promptSuggestions } });
  const shared = {
    id: "setup",
    label: "Setup",
    command: "echo backup-shared-marker > should-not-exist",
    hook: "setup",
    preview: null,
  };
  const local = {
    id: "clean",
    label: "Clean",
    command: "echo backup-local-marker",
    hook: "cleanup" as const,
    preview: null,
  };
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: [shared] }));
  const actions = <T extends ProjectActionCommand>(operation: T) =>
    request({ type: "projectActions", threadId: id, root, operation });
  const catalog = await actions({ type: "inspect" });
  const saved = await actions({ type: "save", revision: catalog.revision, action: local });
  const approved = await actions({
    type: "trust",
    revision: saved.revision,
    id: shared.id,
    trusted: true,
  });
  assert.deepEqual(approved.trusted, [shared.id]);
  await act({ type: "submit", text: "original history" });
  await t.waitFor(
    () =>
      assert.ok(
        web.views.some((v) =>
          v.entries?.changed.some(
            ([, row]) => "text" in row && row.text === "Received: original history",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  // Capture a real delivered notification and an unanswered form mid-run.
  const grant = () => primary.views.findLast((v) => v.chat?.workspaceTools)?.chat?.workspaceTools;
  await t.waitFor(() => assert.ok(grant()), { timeout: 15000 });
  await access(true, grant()!.revision);
  const task = await call(t, "schedule_task", {
    name: "Daily check",
    prompt: "do not send",
    timing: { type: "interval", minutes: 30 },
  });
  assert.equal((await connect(id)).views[0].schedules[0]?.createdBy?.pending, true);
  const worker = await call(t, "delegate_task", {
    title: "Ask for input",
    task: "questions",
    start: true,
  });
  await t.waitFor(
    () =>
      assert.ok(
        web.views.some((v) => v.entries?.changed.some(([, e]) => "wakeId" in e && e.wakeId)),
      ),
    { timeout: 15000 },
  );
  const question = (await connect(worker.threadId)).views[0].chat.permissions[0];
  assert.ok(question);
  assert.equal(question.type, "question");
  await act({ type: "submit", text: "delegate isolated" });
  const proposal = () =>
    web.views.flatMap((v) => Object.values(v.threads ?? {})).find((s) => s?.worktreeProposal);
  await t.waitFor(() => assert.equal(proposal()?.worktreeProposal?.branch, "review/changes"), {
    timeout: 15000,
  });
  const child = proposal();
  assert.ok(child?.worktreeProposal);
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(web.views.some((v) => v.chat?.permissions.length)));
  const file = { mimeType: "image/png", data: "AAEC/w==", name: "diagram.png" };
  const empty = { mimeType: "text/plain", data: "" };
  await act({ type: "attachImages", images: [file, empty] });
  const files = (await connect(id)).views[0].outbox.images;
  await act({ type: "submit", text: "queued", attachmentIds: files.map((image) => image.id) });
  await act({ type: "submit", text: "next" });
  await act({ type: "attachImages", images: [file, empty] });
  await act({ type: "setDraft", draft: "stash" });
  await act({ type: "stashPrompt", draft: "stash" });
  await act({ type: "setDraft", draft: "saved draft" });
  const source = (await connect(id)).views[0];
  await web.request({
    type: "preferences",
    changes: {
      labThreadProfiler: true,
      labPinnedPhrases: true,
      labHome: true,
      agentMessages: "off",
    },
  });
  const homeLayout = [
    { section: "recent", hidden: false },
    { section: "running", hidden: true },
  ] as const;
  await web.request({
    type: "preferences",
    changes: { homeLayout: [...homeLayout], expectedHomeLayout: [] },
  });
  const phrase = {
    slot: 4,
    text: "Summarize the plan",
    icon: "list-checks",
    color: "teal",
  } as const;
  await web.request({ type: "pinPhrase", content: phrase });
  const timeline = { type: "loadProfile", threadId: id, limit: 50 } as const;
  const original = (await web.request(timeline)).turns.find(
    (turn) => turn.prompt === "original history",
  );
  assert.ok(original && !original.active);
  const detail = { ...timeline, turn: original.id };
  const recorded = (await web.request(detail)).turns;
  assert.ok(recorded[0]?.spans?.length);
  const board = { type: "taskGraph", root, threadId: id } as const;
  const localTask = "Check archived guide links";
  await web.request({
    type: "editWork",
    root,
    threadId: id,
    ownerId: id,
    revision: (await web.request(board)).revision,
    edit: { action: "create", title: localTask },
  });
  assert.ok((await web.request(board)).tasks.some((item) => item.title === localTask));
  const current = (await connect(id)).views[0];
  const projectId = current.projectFolders.find((f) => f.root === root)!.id!;
  await request({
    type: "setProjectSnooze",
    projectId,
    revision: current.resourceRevision,
    change: { type: "snooze", until: null },
  });
  const path = join(root, "saved.tuki");
  const exported = backup("export", path);
  const review = backup("review", path);
  assert.deepEqual(review, exported);
  assert.equal(review.queued, 2);
  assert.equal(review.schedules, 1);
  assert.deepEqual(review.projects.toSorted(), [root, alias].toSorted());
  const bytes = readFileSync(path);
  const { token, clientToken: webToken } = JSON.parse(
    readFileSync(join(root, "running.json"), "utf8"),
  );
  for (const secret of [
    token,
    webToken,
    source.threads[id]!.sessionId,
    "running.json",
    "requestId",
    question.requestId,
    "wakeId",
    "delegatedRun",
    "projectWork",
    localTask,
    approved.revision,
    "backup-shared-marker",
    "backup-local-marker",
    "projectActions",
    "trackedRepositories",
    "labThreadProfiler",
  ])
    assert.ok(secret && !bytes.includes(secret));
  assert.throws(() => backup("export", path));
  assert.deepEqual(readFileSync(path), bytes);
  await act({ type: "setDraft", draft: "newer original" });
  const other = join(root, "other.tuki");
  backup("export", other);
  const before = readdirSync(root);
  assert.throws(() => backup("restore", other, review.digest, root));
  writeFileSync(other, bytes.subarray(0, -3));
  assert.throws(() => backup("review", other));
  assert.throws(() => backup("restore", other, review.digest, root));
  assert.deepEqual(readdirSync(root), before);
  const { profile } = backup("restore", path, review.digest, root);
  assert.deepEqual(readdirSync(profile), ["tuki.sqlite3"]);
  assert.equal((await connect(id, true)).views[0].threads[id]?.draft, "newer original");
  await restartAfter(0, { dataDir: profile });
  const restoredId = primary.views[0].projectFolders.find((f) => f.root === root)!.id!;
  assert.notEqual(restoredId, projectId);
  assert.deepEqual(primary.views[0].projectSnoozes, {
    [restoredId]: { type: "snoozed", until: null },
  });
  assert.equal(primary.views[0].preferences.labScheduledTasks, false);
  assert.equal(primary.views[0].preferences.labThreadProfiler, false);
  assert.equal(primary.views[0].preferences.labPinnedPhrases, false);
  assert.equal(primary.views[0].preferences.labHome, false);
  assert.equal(primary.views[0].preferences.agentMessages, "off");
  assert.deepEqual(primary.views[0].preferences.homeLayout, homeLayout);
  assert.deepEqual(
    primary.views[0].preferences.pinnedPhrases.map(({ content }) => content),
    [phrase],
  );
  assert.equal(primary.views[0].schedules.length, 0);
  await assert.rejects(
    (await connect(id, true)).request(detail),
    /Turn on Thread profiler in Settings.*Lab/,
  );
  await request({
    type: "preferences",
    changes: { labScheduledTasks: true, labThreadProfiler: true },
  });
  const restored = await actions({ type: "inspect" });
  assert.deepEqual(restored.shared, [shared]);
  assert.deepEqual(restored.local, []);
  assert.deepEqual(restored.trusted, []);
  const run = { type: "run" as const, id: shared.id, terminalId: crypto.randomUUID() };
  await assert.rejects(actions({ ...run, revision: approved.revision }), /changed/i);
  await assert.rejects(actions({ ...run, revision: restored.revision }), /review/i);
  assert.ok(!readdirSync(root).includes("should-not-exist"));
  assert.deepEqual(
    (await request({ type: "projects" })).projects.toSorted(),
    [root, alias].toSorted(),
  );
  for (const viewer of [await connect(id), await connect(id, true)]) {
    const v = viewer.views[0];
    assert.ok(v.threads[id] && v.schedules[0]);
    assert.equal(v.threads[id].draft, "saved draft");
    assert.equal(v.threads[id].restoredThrough, v.entries.changed.at(-1)![1].position);
    assert.equal(v.threads[id].sessionId, undefined);
    assert.equal(v.threads[id].busy, false);
    assert.equal(v.preferences.fontSize, 19);
    assert.equal(v.preferences.autoResume, false);
    assert.equal(v.preferences.openLinksExternally, true);
    assert.deepEqual(v.preferences.promptSuggestions, promptSuggestions);
    assert.deepEqual((await viewer.request(detail)).turns, recorded);
    assert.deepEqual(v.outbox, source.outbox);
    assert.equal(v.outbox.images[0]?.name, "diagram.png");
    assert.equal(v.outbox.images[1]?.data, "");
    assert.equal(v.chat.paused, true);
    assert.equal(v.chat.status, "idle");
    assert.deepEqual(v.chat.permissions, []);
    assert.equal(v.chat.workspaceTools, undefined);
    assert.deepEqual(v.schedules[0].spec, task.spec);
    assert.deepEqual(v.schedules[0].createdBy, {
      threadId: id,
      provider: "claude",
      pending: false,
    });
    assert.equal(v.schedules[0].enabled, false);
    assert.equal(v.schedules[0].nextRunAt, null);
    assert.ok(
      v.entries.changed.some(([, e]) => "text" in e && e.text === "Received: original history"),
    );
    const notice = v.entries.changed.find(([, e]) => "delegationNotice" in e)?.[1];
    assert.ok(notice?.type === "user", "keep the question notice at its original turn");
    assert.equal(notice.text, "A delegated task needs input");
    assert.deepEqual("wakeChildren" in notice && notice.wakeChildren, [worker.threadId]);
  }
  await assert.rejects(
    request({ type: "runSchedule", id: task.id, revision: task.revision }),
    /changed/,
  );
  const restoredWorker = await connect(worker.threadId);
  assert.ok(
    restoredWorker.views[0].entries.changed.some(
      ([, e]) => e.type === "notice" && "taskParent" in e && e.taskParent === id,
    ),
  );
  for (const view of [primary.views[0], restoredWorker.views[0]]) {
    assert.equal(view.chat.interruptedTask, undefined);
    assert.equal(view.chat.uncertainPrompt, undefined);
    assert.deepEqual(view.chat.permissions, []);
    assert.ok(
      view.entries.changed.every(
        ([, e]) =>
          !("taskId" in e && e.taskId) &&
          !("groupId" in e && e.groupId) &&
          !("wakeId" in e && e.wakeId),
      ),
    );
  }
  assert.deepEqual(restoredWorker.views[0].outbox.queue, []);
  await assert.rejects(
    thread(restoredWorker, worker.threadId).act({
      type: "continueTask",
      provider: "claude",
      taskId: worker.taskId,
      message: "must stay stopped",
    }),
    /cannot|no longer/,
  );
  const isolated = await connect(child.id);
  const draft = isolated.views[0].threads[child.id];
  assert.ok(draft);
  await assert.rejects(
    isolated.request({
      type: "projectActions",
      threadId: child.id,
      root,
      operation: { type: "inspect" },
    }),
    /worktree/i,
  );
  assert.equal(draft.workspace, root);
  assert.equal(draft.draft, "Check project files");
  assert.deepEqual(draft.worktreeProposal, child.worktreeProposal);
  await assert.rejects(
    thread(isolated, child.id).act({ type: "submit", text: draft.draft }),
    /worktree/i,
  );
  await thread(primary, id).act({ type: "resumeQueue", revision: source.outbox.queueRevision! });
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(([, e]) => "text" in e && e.text === "Received: next"),
        ),
      ),
    { timeout: 15000 },
  );
  // Even a new live grant cannot revive the old request or skip checkout review.
  const restoredParent = thread(primary, id);
  await t.waitFor(() => assert.ok(grant()), { timeout: 15000 });
  await restoredParent.access(true, grant()!.revision);
  for (const image of source.outbox.images)
    await restoredParent.act({ type: "removeImage", id: image.id });
  const stale = await restoredParent.call(t, "task_answer", {
    taskId: worker.taskId,
    requestId: question.requestId,
    content: { amount: 3, enabled: false },
  });
  assert.match(stale.error, /expired task question/);
  const bypass = await restoredParent.call(t, "tuki_thread_send", {
    threadId: child.id,
    message: "skip checkout",
  });
  assert.match(bypass.error, /Cannot control/);
  assert.deepEqual(
    (await connect(child.id)).views[0].threads[child.id]!.worktreeProposal,
    child.worktreeProposal,
  );
  await restartAfter(0);
  assert.equal(primary.views[0].threads[id]?.draft, "newer original");
  assert.deepEqual(primary.views[0].outbox, source.outbox);
  assert.equal(primary.views[0].schedules[0]?.enabled, true);
});
