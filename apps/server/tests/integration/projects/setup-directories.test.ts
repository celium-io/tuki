import type { WorktreeList } from "@tuki/protocol";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  useServer,
  connect,
  type RpcClient,
  latestChat,
  primary,
  request,
  restartAfter,
  setupTarget,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

async function profile(name: string, version = "v2") {
  const { root } = await request({ type: "projects" });
  const options = {
    dataDir: join(root, name),
    codexScript: "session-options.ts",
    codexFlag: version,
  };
  mkdirSync(options.dataDir);
  await restartAfter(0, options);
  return { root, options, id: primary.views[0].selected };
}

async function setFolder(client: RpcClient, id: string, folder: string | null) {
  const target = await setupTarget(id);
  const { act } = thread(client, id);
  if (!folder) return act({ type: "clearSetup", target });
  const setup = { instructions: "", replace: false, directories: [folder] };
  await act({ type: "setSetup", target, setup });
}

for (const version of ["v1", "v2"]) {
  for (const sessionId of [null, "saved"]) {
    test(
      version +
        (sessionId
          ? " rejects a closed folder before resuming a saved session"
          : " rechecks a restored setup and permits a reopened project"),
      async (t) => {
        const { root, options, id } = await profile(
          "restored-" + version + (sessionId ?? ""),
          version,
        );
        const extra = join(options.dataDir, "docs");
        mkdirSync(extra);
        await request({ type: "addRoot", root: extra });
        const editor = await connect(id);
        const extraThread = Object.values(editor.views[0].threads).find(
          (t) => t.workspace === extra,
        );
        assert.ok(extraThread);
        await thread(primary, extraThread.id).act({ type: "deleteThread" });
        await setFolder(editor, id, extra);
        await thread(editor, id).act({ type: "changeProvider", provider: "codex" });
        if (sessionId) {
          const projectId = editor.views[0].projectFolders.find((f) => f.root === root)?.id;
          assert.ok(projectId);
          const target = { threadId: id, projectId };
          await editor.request({ type: "preferences", changes: { labContexts: true } });
          const { revision } = await editor.request({ type: "projectContext", ...target });
          await editor.request({
            type: "saveProjectContext",
            ...target,
            revision,
            instructions: "Review the project outline",
            memory: "",
            notes: "",
          });
        }
        // Reproduce an older profile where closing a project left a saved reference.
        await restartAfter(0);
        const db = new DatabaseSync(join(options.dataDir, "tuki.sqlite3"));
        try {
          assert.equal(db.prepare("DELETE FROM projects WHERE root=?").run(extra).changes, 1);
          if (sessionId) {
            assert.equal(
              db
                .prepare("UPDATE threads SET data=json_set(data,'$.sessionId',?) WHERE id=?")
                .run(sessionId, id).changes,
              1,
            );
          }
        } finally {
          db.close();
        }
        await restartAfter(0, options);
        const client = await connect(id);
        const { act } = thread(client, id);
        const log = join(root, "requests.jsonl");
        const calls = () =>
          existsSync(log)
            ? readFileSync(log, "utf8")
                .trim()
                .split("\n")
                .map((row) => JSON.parse(row))
            : [];
        const before = calls().length;
        const notices = () =>
          client.views
            .slice(1)
            .flatMap((v) => v.entries?.changed ?? [])
            .flatMap(([, e]) => (e.type === "notice" ? [e.text] : []));
        await act({ type: "connect" });
        await t.waitFor(() => assert.ok(notices().length || calls().length > before), {
          timeout: 10000,
        });
        assert.equal(calls().length, before, "a closed folder reached the adapter");
        assert.match(notices().at(-1) ?? "", /Reopen the folders in Session setup or remove them/);
        assert.ok(!JSON.stringify(client.views).includes("Review the project outline"));
        const restored = (await connect(id, true)).views[0];
        assert.ok(restored.threads[id]);
        assert.deepEqual(restored.threads[id].setup?.directories, [extra]);
        assert.equal(restored.threads[id].sessionId ?? null, sessionId);
        assert.equal(restored.chat.workspaceTools, undefined);
        if (sessionId) return;
        await request({ type: "addRoot", root: extra });
        await act({ type: "connect" });
        await t.waitFor(() => assert.equal(latestChat(client, id)?.status, "ready"), {
          timeout: 10000,
        });
        const started = calls().slice(before);
        assert.equal(started.length, 1);
        assert.equal(started[0].method, "session/new");
        assert.equal(started[0].cwd, root);
        assert.deepEqual(started[0].additionalDirectories, [extra]);
      },
    );
  }
}

test("an agent cannot remove a project referenced by another thread's setup", async (t) => {
  const { root, id, options } = await profile("project");
  const extra = join(options.dataDir, "notes");
  mkdirSync(extra);
  const editor = await connect(id, true);
  await request({ type: "addRoot", root });
  const actor = (await connect()).views[0].selected;
  assert.notEqual(actor, id);
  const { act, access, call } = thread(primary, actor);
  await act({ type: "connect" });
  const grant = () => latestChat(primary, actor)?.workspaceTools;
  await t.waitFor(() => assert.ok(grant()), { timeout: 10000 });
  await access(true, grant()!.revision);
  await call(t, "tuki_project_create", { root: extra });
  await setFolder(editor, id, extra);
  const remove = () => call(t, "tuki_project_delete", { root: extra });
  assert.match((await remove()).error, /Session setup/);
  assert.ok((await request({ type: "projects" })).projects.includes(extra));
  await setFolder(editor, id, null);
  assert.deepEqual(await remove(), { removed: extra });
  assert.ok(!(await request({ type: "projects" })).projects.includes(extra));
  assert.ok(existsSync(extra));
});

async function managedCheckout(name: string) {
  const { id, options } = await profile(name);
  const root = join(options.dataDir, "repo");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "-c",
    "core.hooksPath=" + join(options.dataDir, "disabled"),
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  await request({ type: "addRoot", root });
  const source = { root, threadId: (await connect()).views[0].selected };
  const list = (): Promise<WorktreeList> => request({ type: "worktrees", ...source });
  const base = (await list()).bases.find((b) => b.name === "refs/heads/main");
  assert.ok(base);
  const child = await request({
    type: "createWorktree",
    ...source,
    branch: "notes",
    base,
    mode: "child",
  });
  await thread(primary, child).act({ type: "deleteThread" });
  await thread(primary, source.threadId).act({ type: "selectThread" });
  const checkout = async () => (await list()).checkouts.find((row) => row.branch === "notes");
  const target = await checkout();
  assert.ok(target);
  assert.equal(target.inUse, false);
  const remove = () => request({ type: "removeWorktree", ...source, target });
  return { id, options, source, target, checkout, remove };
}

test("an unused managed checkout stays protected until removed from Session setup", async () => {
  const { id, target, checkout, remove } = await managedCheckout("managed");
  const editor = await connect(id, true);
  await setFolder(editor, id, target.path);
  await assert.rejects(remove(), /Session setup/);
  assert.equal((await checkout())?.inUse, true);
  assert.ok(existsSync(target.path));
  await setFolder(editor, id, null);
  assert.equal((await checkout())?.inUse, false);
  await remove();
  assert.equal(await checkout(), undefined);
  assert.ok(!existsSync(target.path));
});

for (const kind of ["alias", "nested"]) {
  test("a restored setup protects a checkout through a closed " + kind + " project", async () => {
    const { id, options, source, target, checkout, remove } = await managedCheckout(kind);
    const folder = kind === "alias" ? join(options.dataDir, "link") : join(target.path, "docs");
    if (kind === "alias") symlinkSync(target.path, folder, "junction");
    else mkdirSync(folder);
    await assert.rejects(request({ type: "addRoot", root: folder }), /managed home/);
    await setFolder(await connect(id, true), id, target.path);
    // Older profiles can retain the setup after the user closed its project.
    await restartAfter(0);
    {
      using db = new DatabaseSync(join(options.dataDir, "tuki.sqlite3"));
      assert.equal(
        db
          .prepare(
            "UPDATE threads SET data=json_set(data,'$.setup.directories',json_array(?)) WHERE id=?",
          )
          .run(folder, id).changes,
        1,
      );
    }
    await restartAfter(0, options);
    await thread(primary, source.threadId).act({ type: "selectThread" });
    const editor = await connect(id, true);
    assert.deepEqual(editor.views[0].threads[id]?.setup?.directories, [folder]);
    const inspect = () =>
      request({
        type: "projectActions",
        ...source,
        checkout: target,
        operation: { type: "inspect" },
      });
    await assert.rejects(remove(), /Session setup/);
    assert.ok(existsSync(folder));
    assert.equal((await checkout())?.inUse, true);
    await assert.rejects(inspect(), /Session setup/);
    await setFolder(editor, id, null);
    assert.equal((await checkout())?.inUse, false);
    await inspect();
    await remove();
    assert.ok(!existsSync(target.path));
  });
}
