import { mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import {
  connect,
  latestChat,
  primary,
  profileDir,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";
import type { SuggestionLaunch } from "@tuki/protocol";

useServer();
async function sample(t: TestContext) {
  const source = primary.views[0];
  const id = source.selected;
  const { workspace: root, provider } = source.threads[id]!;
  const projectId = source.projectFolders.find((p) => p.root === root)?.id;
  assert.ok(projectId);
  const act = thread(primary, id).act;
  const start = primary.views.length;
  const previous = source.entries.changed.at(-1)?.[1].position ?? -1;
  await act({ type: "submit", text: "Suggest five improvements for the map" });
  const reply = () =>
    primary.views
      .slice(start)
      .filter((v) => v.selected === id)
      .flatMap((v) => v.entries?.changed ?? [])
      .find(
        ([, e]) =>
          e.position > previous && e.type === "agent" && e.text.includes("Save favorite walks"),
      )?.[1];
  await t.waitFor(
    () => {
      assert.ok(reply());
      assert.equal(latestChat(primary, id)?.status, "ready");
    },
    { timeout: 10000 },
  );
  const row = reply();
  assert.ok(row?.type === "agent");

  const suggestion: SuggestionLaunch = {
    position: row.position,
    time: row.time,
    reply: row.text,
    line: 3,
    prompt: "Map the rivers",
    root,
    provider,
    projectId,
    model: null,
    revision: null,
    isolated: false,
  };
  const command = (changes: Partial<SuggestionLaunch> = {}) =>
    ({
      type: "launchSuggestion",
      threadId: id,
      suggestion: { ...suggestion, ...changes },
    }) as const;
  return { id, act, command, row };
}

test("a reviewed suggestion confirms its chosen model and Auto before dispatch", async (t) => {
  await restartAfter(0, {
    dataDir: mkdtempSync(join(profileDir(), "suggestion-mode-")),
    codexScript: "session-options.ts",
    codexFlag: "v1-live-automatic",
  });
  t.after(() => restartAfter(0));
  const { command } = await sample(t);
  const launch = command({ provider: "codex", model: "plus" });
  const log = join(launch.suggestion.root, "requests.jsonl");
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s))
      .filter((r) => r.method !== "session/options");
  const id = await primary.request(launch);
  await t.waitFor(() => assert.ok(calls().some((r) => r.method === "session/prompt")), {
    timeout: 15000,
  });
  assert.deepEqual(
    calls().map((r) => [r.method, r.params?.configId, r.params?.value]),
    [
      ["session/new", undefined, undefined],
      ["session/set_config_option", "model", "plus"],
      ["session/set_config_option", "mode", "agent"],
      ["session/prompt", undefined, undefined],
    ],
  );
  await assert.rejects(primary.request(launch), /already created/i);
  assert.equal(calls().length, 4);
  assert.equal(
    (await connect(id)).views[0].chat.options.find((o) => o.id === "mode")?.value,
    "agent",
  );
  const prompts = () => calls().filter((r) => r.method === "session/prompt").length;
  const missing = await primary.request(command({ provider: "codex", line: 4, model: "removed" }));
  const viewer = await connect(missing);
  const blocked = thread(viewer, missing);
  await t.waitFor(() => assert.equal(latestChat(viewer, missing)?.paused, true), {
    timeout: 15000,
  });
  const queue = (await connect(missing)).views[0].outbox;
  await blocked.act({ type: "resumeQueue", revision: queue.queueRevision! });
  assert.equal((await connect(missing)).views[0].chat.paused, true);
  await blocked.act({ type: "removeQueued", id: queue.queue[0]!.id });
  await t.waitFor(() =>
    assert.equal(latestChat(viewer, missing)?.options.find((o) => o.id === "mode")?.value, "agent"),
  );
  assert.equal(prompts(), 1);
  await primary.request({
    type: "setThreadDefaults",
    root: launch.suggestion.root,
    expected: {},
    defaults: { approvals: { provider: "codex", value: "bypassPermissions" } },
  });
  const owner = await connect(id);
  const save = thread(owner, id).act;
  const value = "bypassPermissions";
  await save({ type: "confirmApproval", value, revision: owner.views[0].chat.approvalRevision! });
  await t.waitFor(() =>
    assert.equal(latestChat(owner, id)?.options.find((o) => o.id === "mode")?.value, value),
  );
  await save({
    type: "setAccessDefault",
    provider: "codex",
    value,
    expected: null,
    revision: latestChat(owner, id)!.approvalRevision!,
  });
  // The second failure surfaces on removal, without a new provider event.
  const both = await primary.request(command({ provider: "codex", line: 5, model: "removed" }));
  const recovery = await connect(both);
  const recover = thread(recovery, both).act;
  await t.waitFor(() => assert.equal(latestChat(recovery, both)?.paused, true), {
    timeout: 15000,
  });
  const failed = (await connect(both)).views[0].outbox.queue[0]!;
  const other = await connect(id);
  await other.request({
    type: "clearAccessDefault",
    provider: "codex",
    revision: other.views[0].preferences.accessDefaults.codex!.revision,
  });
  await recover({ type: "removeQueued", id: failed.id });
  const revision = (await connect(both)).views[0].chat.defaultRevision;
  assert.ok(revision);
  await recover({ type: "useAgentSettings", revision });
  assert.ok(!(await connect(both)).views[0].chat.defaultRevision);
  assert.equal(calls().filter((r) => r.params?.value === value).length, 1);
  assert.equal(prompts(), 1);

  const review = await primary.request(command({ provider: "codex", line: 7 }));
  const waiting = await connect(review);
  await t.waitFor(() => assert.ok(latestChat(waiting, review)?.defaultRevision), {
    timeout: 15000,
  });
  const held = (await connect(review)).views[0];
  assert.equal(held.chat.paused, true);
  const { act } = thread(waiting, review);
  const resume = { type: "resumeQueue", revision: held.outbox.queueRevision! } as const;
  await assert.rejects(act(resume), /confirm/i);
  await act({ type: "useAgentSettings", revision: held.chat.defaultRevision! });
  assert.equal((await connect(review)).views[0].chat.paused, true);
  assert.equal(prompts(), 1);
  await act(resume);
  await t.waitFor(() => assert.equal(prompts(), 2), { timeout: 15000 });
});

test("separate suggestion launches keep their source and receipt across viewers and restart", async (t) => {
  const { id, act, command, row } = await sample(t);
  const other = await connect(id);
  await act({ type: "setDraft", draft: "Keep my draft" });
  await assert.rejects(primary.requestRaw(command({ line: -1 })), /invalid workspace command/i);
  await assert.rejects(primary.request(command({ time: 0 })), /reply changed/i);
  await assert.rejects(
    primary.request(command({ reply: row.text + " changed" })),
    /reply changed/i,
  );
  await assert.rejects(primary.request(command({ projectId: "old" })), /project changed/i);
  await assert.rejects(primary.request(command({ revision: "old" })), /agent changed/i);
  await assert.rejects(primary.request(command({ line: 1 })), /numbered item/i);
  await assert.rejects(primary.request(command({ prompt: " " })), /numbered item/i);
  const results = await Promise.allSettled([
    primary.request(command()),
    other.request(command({ prompt: "Another river" })),
  ]);
  const success = results.find((r) => r.status === "fulfilled");
  assert.ok(
    success,
    JSON.stringify(results.map((r) => (r.status === "rejected" ? String(r.reason) : r.value))),
  );
  assert.match(String(results.find((r) => r.status === "rejected")?.reason), /already created/i);
  const child = await connect(success.value);
  assert.equal(child.views[0].threads[success.value]?.parentId, undefined);
  await t.waitFor(
    () =>
      assert.ok(
        child.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.type === "agent" &&
              e.text ===
                "Received: " + (results[0] === success ? "Map the rivers" : "Another river"),
          ),
        ),
      ),
    { timeout: 10000 },
  );
  await assert.rejects(child.request(command({ line: 4 })), /original conversation/i);
  using repo = mkdtempDisposableSync(join(tmpdir(), "tuki-routes-"));
  const repository = realpathSync(repo.path);
  await primary.request({ type: "addRoot", root: repository });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repository, ...args], { encoding: "utf8", windowsHide: true });
  git("init", "-q");
  git(
    "-c",
    "user.name=Example",
    "-c",
    "user.email=example@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "Start",
  );
  const owner = await connect(id);
  const project = owner.views[0].projectFolders.find((p) => p.root === repository);
  assert.ok(project?.id);
  const before = Object.keys(owner.views[0].threads);
  assert.ok(before.includes(success.value));
  const launch = command({
    root: repository,
    projectId: project.id,
    line: 7,
    isolated: true,
    prompt: "show checkout and model",
    model: "other",
  });
  const checkouts = () => [git("worktree", "list", "--porcelain"), git("branch", "--list")];
  const original = checkouts();
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"), {
      timeout: 5000,
    });
    db.exec(
      "CREATE TRIGGER reject_thread BEFORE INSERT ON threads BEGIN SELECT RAISE(FAIL, 'unavailable'); END",
    );
    try {
      await assert.rejects(owner.request(launch), /unavailable/i);
      assert.deepEqual(checkouts(), original);
    } finally {
      db.exec("DROP TRIGGER reject_thread");
    }
  }
  await assert.rejects(
    owner.request(command({ ...launch.suggestion, branch: "bad..name" })),
    /valid, unused branch/,
  );
  assert.deepEqual(checkouts(), original);
  const named = await owner.request(command({ ...launch.suggestion, line: 4, branch: "park-map" }));
  assert.match(checkouts()[0]!, /refs\/heads\/park-map\b/);
  const namedViewer = await connect(named);
  await t.waitFor(
    () =>
      assert.ok(
        namedViewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.type === "agent" &&
              e.text === JSON.stringify([namedViewer.views[0].threads[named]!.workspace, "other"]),
          ),
        ),
      ),
    { timeout: 10000 },
  );
  const isolated = await owner.request(launch);
  const checkout = await connect(isolated);
  const path = checkout.views[0].threads[isolated]!.workspace;
  assert.notEqual(path, repository);
  assert.match(checkouts()[0]!, /refs\/heads\/follow-up-5-[a-f0-9]{6}\b/);
  assert.doesNotMatch(checkouts().join("\n"), /show-checkout-and-model/);
  await t.waitFor(
    () =>
      assert.ok(
        checkout.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === JSON.stringify([path, "other"]),
          ),
        ),
      ),
    { timeout: 10000 },
  );
  await restartAfter(0);
  const restored = await connect(id);
  assert.equal(restored.views[0].threads[id]?.draft, "Keep my draft");
  assert.equal(restored.views[0].threads[isolated]?.lastModelId, "other");
  assert.deepEqual(
    Object.keys(restored.views[0].threads).sort(),
    [...before, named, isolated].sort(),
  );

  await assert.rejects(
    restored.request(command()),
    /already created/i,
    "A saved suggestion must not launch twice after restart",
  );
  await assert.rejects(restored.request(command({ line: 7 })), /already created/i);
});

test("a paired viewer starts a thread without host access or checkout privileges", async (t) => {
  const { phone, stop, desktop } = await startPhoneHost();
  t.after(stop);
  const { id, command } = await sample(t);
  assert.equal(phone.views[0].selected, id);
  assert.equal(desktop.views[0].preferences.defaultBrowserAccess, true);
  assert.equal(desktop.views[0].preferences.defaultWorkspaceTools, true);
  await assert.rejects(
    phone.request(command({ line: 5, isolated: true })),
    /unavailable|not allowed/i,
  );
  const created = await phone.request(
    command({
      line: 5,
      prompt: 'tuki:{"name":"tuki_settings_read","arguments":{}}',
    }),
  );
  const owner = await connect(created);
  await t.waitFor(
    () => {
      const response = owner.views
        .flatMap((v) => v.entries?.changed ?? [])
        .find(([, e]) => e.type === "agent")?.[1];
      assert.ok(response?.type === "agent");
      assert.match(JSON.parse(response.text).error, /workspace tools/i);
      const state = latestChat(owner, created);
      assert.equal(state?.browserAccess, false);
      assert.equal(state?.workspaceTools?.enabled, false);
    },
    { timeout: 15000 },
  );
});
