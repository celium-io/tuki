import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckpointAction } from "@tuki/protocol";
import {
  connect,
  primary,
  request,
  requiredChat,
  thread,
  useServer,
  restartAfter,
} from "@tuki/testing/workspace-rpc";

useServer();

test("a checkpoint restores only the selected tracked edit once, with a matching preview and checkout", async (t) => {
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-edits-"));
  t.after(() => dir.remove());
  const initial = join(dir.path, "original");
  const replacement = join(dir.path, "replacement");
  const alias = join(dir.path, "paths");
  mkdirSync(initial);
  mkdirSync(replacement);
  symlinkSync(initial, alias, "junction");
  await request({ type: "addRoot", root: alias });
  const id = (await connect()).views[0].selected;
  await thread(primary, id).act({ type: "selectThread" });
  const viewer = await connect(id, true);
  const root = viewer.views[0].threads[id]!.workspace;
  assert.equal(root, alias);
  const file = join(root, "routes.txt");
  const neighbor = join(root, "notes.txt");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", join(dir.path, "disabled"));
  writeFileSync(file, "Lake\n");
  writeFileSync(neighbor, "Park\n");
  git("add", "routes.txt", "notes.txt");
  git("-c", "user.name=Example", "-c", "user.email=dev@example.com", "commit", "-qm", "Paths");
  const original = "Home\r\nLake\r\n";
  writeFileSync(file, original);
  const { act } = thread(primary, id);
  const command = <A extends CheckpointAction>(action: A) =>
    ({ type: "codeCheckpoints", threadId: id, root, action }) as const;
  const list = () => request(command({ type: "list" }));
  assert.deepEqual(await list(), []);
  async function edit(changeWhilePending = false) {
    await act({ type: "submit", text: "edit tracked file" });
    // The first prompt also starts the agent, which can take seconds on a busy computer.
    await t.waitFor(
      () => {
        const permission = requiredChat(primary, id).permissions[0];
        assert.ok(permission && "title" in permission);
        assert.equal(permission.title, "Replace project file");
        assert.match(permission.detail, /^Replace routes\.txt\nLine endings · CRLF → LF\n/);
      },
      { timeout: 15000 },
    );
    if (changeWhilePending) writeFileSync(file, "Concurrent work\n");
    await act({
      type: "respond",
      requestId: requiredChat(primary, id).permissions[0]!.requestId,
      optionId: "once",
    });
    await t.waitFor(() => assert.equal(requiredChat(primary, id).status, "ready"), {
      timeout: 15000,
    });
  }
  await edit(true);
  assert.equal(readFileSync(file, "utf8"), "Concurrent work\n");
  assert.deepEqual(await list(), []);
  writeFileSync(file, original);
  await edit();
  const edited = "Home\nGarden\n";
  assert.equal(readFileSync(file, "utf8"), edited);
  const items = await list();
  assert.deepEqual(
    items.map((i) => i.path),
    ["routes.txt"],
  );
  const checkpoint = items[0]!.id;
  const preview = command({ type: "preview", id: checkpoint });
  const result = await viewer.request(preview);
  assert.deepEqual([result.current, result.restored], [edited, original]);
  assert.equal(result.lineEndings, "Line endings · LF → CRLF");
  assert.ok(result.preview);
  const restore = command({
    type: "restore",
    id: checkpoint,
    preview: result.preview,
  });
  await assert.rejects(request({ ...preview, threadId: "wrong" }), /Select/);
  await assert.rejects(
    request(command({ type: "restore", id: checkpoint, preview: "wrong" })),
    /Preview/,
    "Reject an unrelated preview before replacing the file",
  );
  await assert.rejects(
    primary.requestRaw({
      ...preview,
      action: { ...preview.action, path: "notes.txt" },
    }),
    /Invalid workspace command/,
  );
  git("add", "routes.txt");
  const staged = git("show", ":routes.txt");
  assert.notDeepEqual(staged, git("show", "HEAD:routes.txt"));
  await assert.rejects(viewer.request(restore), /checkout changed/);
  assert.deepEqual(git("show", ":routes.txt"), staged);
  assert.equal(readFileSync(file, "utf8"), edited);
  git("restore", "--staged", "routes.txt");
  git("switch", "-qc", "other");
  await assert.rejects(viewer.request(restore), /checkout changed/);
  git("switch", "-q", "main");
  writeFileSync(join(replacement, "routes.txt"), edited);
  unlinkSync(alias);
  symlinkSync(replacement, alias, "junction");
  await assert.rejects(viewer.request(restore));
  assert.equal(readFileSync(join(replacement, "routes.txt"), "utf8"), edited);
  unlinkSync(alias);
  symlinkSync(initial, alias, "junction");
  await request({
    type: "saveDocument",
    root,
    path: "routes.txt",
    expected: edited,
    text: "New draft\n",
  });
  await assert.rejects(viewer.request(restore), /changed/);
  assert.equal(readFileSync(file, "utf8"), "New draft\n");
  writeFileSync(file, original);
  await edit();
  const latest = (await list())[0]!.id;
  assert.notEqual(latest, checkpoint);
  const fresh = await request(command({ type: "preview", id: latest }));
  const accepted = command({
    type: "restore",
    id: latest,
    preview: fresh.preview,
  });
  await assert.rejects(request(restore), /changed/);
  writeFileSync(neighbor, "Keep this.\n");
  const replies = await Promise.allSettled([request(accepted), viewer.request(accepted)]);
  assert.equal(replies.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(readFileSync(neighbor, "utf8"), "Keep this.\n");
  assert.deepEqual(await list(), []);
  await assert.rejects(request(restore), /changed/);
  await edit();
  assert.equal((await list()).length, 1);
  await restartAfter(0);
  const reopened = await connect(id);
  assert.deepEqual(await reopened.request(command({ type: "list" })), []);
  assert.equal(readFileSync(file, "utf8"), edited);
});
