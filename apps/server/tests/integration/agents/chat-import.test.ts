import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { useServer, connect, primary, restartAfter } from "@tuki/testing/workspace-rpc";

useServer();

test(
  "cancel after 50 of 100 chats, restart, refresh the list and import only missing chats",
  { timeout: 240_000 },
  async () => {
    const { root } = await primary.request({ type: "projects" });
    const dataDir = join(root, "import-profile");
    mkdirSync(dataDir);
    const options = {
      dataDir,
      codexScript: "chat-import.ts",
      codexFlag: "--read-only",
    };
    await restartAfter(0, options);
    const list = { type: "listChatImports", root, provider: "codex" } as const;
    const first = await primary.request(list);
    assert.equal(first.chats.length, 100);
    assert.equal(first.readOnly, true);
    assert.equal(first.truncated, false);
    const command = (listingId: string, sessionId: string) =>
      ({ type: "importChat", listingId, sessionId }) as const;
    const initial = command(first.listingId, "chat-0");
    const selected = primary.views[0].selected;
    const browser = await connect(selected, true);
    await assert.rejects(browser.request(list), /profile owner/);
    await assert.rejects(browser.request(initial), /profile owner/);
    const other = await connect(selected);
    await assert.rejects(other.request(initial), /Refresh/);
    await assert.rejects(primary.request(command(first.listingId, "outside")), /listed chat/);
    for (const item of first.chats.slice(0, 50))
      assert.equal(await primary.request(command(first.listingId, item.sessionId)), true);
    assert.equal(primary.views.at(-1)!.selected, selected);
    const snapshot = async () =>
      Object.values((await connect()).views[0].threads).filter((t) => t.provider === "codex");
    assert.equal((await snapshot()).length, 50);
    await restartAfter(0, options);
    await assert.rejects(primary.request(initial), /Refresh/);
    const second = await primary.request(list);
    assert.equal(second.chats.filter((row) => row.saved).length, 50);
    for (const [i, item] of second.chats.entries())
      assert.equal(await primary.request(command(second.listingId, item.sessionId)), i >= 50);
    await restartAfter(0, options);
    const saved = await snapshot();
    assert.equal(saved.length, 100);
    assert.equal(new Set(saved.map((t) => t.sessionId)).size, 100);
    assert.equal(readFileSync(join(root, "reads.txt"), "utf8").trim().split("\n").length, 100);
    const view = (await connect(saved.find((t) => t.sessionId === "chat-51")!.id)).views[0];
    assert.deepEqual(
      view.entries.changed.map(([, e]) => [e.type, "text" in e && e.text]),
      [
        ["user", "Question chat-51"],
        ["agent", "Answer chat-51"],
      ],
    );
  },
);

test("failed replay commits no partial chat and a fresh list invalidates the previous choices", async () => {
  const { root } = await primary.request({ type: "projects" });
  const dataDir = join(root, "retry-profile");
  mkdirSync(dataDir);
  await restartAfter(0, {
    dataDir,
    codexScript: "chat-import.ts",
    codexFlag: "--load",
  });
  const list = { type: "listChatImports", root, provider: "codex" } as const;
  const previous = await primary.request(list);
  const current = await primary.request(list);
  assert.equal(current.readOnly, false);
  const request = {
    type: "importChat",
    listingId: current.listingId,
    sessionId: "chat-0",
  } as const;
  await assert.rejects(primary.request({ ...request, listingId: previous.listingId }), /Refresh/);
  const flag = join(root, "reject-import");
  writeFileSync(flag, "");
  await assert.rejects(primary.request(request), {
    message: "Could not read chats. Check agent sign-in and try again.",
  });
  unlinkSync(flag);
  assert.ok(
    !Object.values((await connect()).views[0].threads).some((t) => t.sessionId === "chat-0"),
  );
  assert.equal(await primary.request(request), true);
  assert.equal(await primary.request(request), false);
  const saved = Object.values((await connect()).views[0].threads).find(
    (thread) => thread.sessionId === "chat-0",
  )!;
  const owner = await connect(saved.id);
  assert.deepEqual(
    owner.views[0].entries.changed.map(([, e]) => "text" in e && e.text),
    ["Question chat-0", "Answer chat-0 [credential hidden]"],
  );
  await owner.request({
    type: "thread",
    threadId: saved.id,
    action: { type: "handoff", from: "codex", provider: "claude" },
  });
  assert.equal((await connect()).views[0].threads[saved.id]!.provider, "claude");
  assert.equal(await primary.request(request), false);
  const after = await primary.request(list);
  assert.equal(after.chats.find((item) => item.sessionId === "chat-0")?.saved, true);
});

test("v2 replaces repeated snapshots and awaits replay completion", async () => {
  const { root } = await primary.request({ type: "projects" });
  const dataDir = join(root, "preview-profile");
  mkdirSync(dataDir);
  await restartAfter(0, {
    dataDir,
    codexScript: "chat-import.ts",
    codexFlag: "--preview",
  });
  const { listingId } = await primary.request({
    type: "listChatImports",
    root,
    provider: "codex",
  });
  assert.equal(
    await primary.request({
      type: "importChat",
      listingId,
      sessionId: "chat-1",
    }),
    true,
  );
  const row = Object.values((await connect()).views[0].threads).find(
    (t) => t.sessionId === "chat-1",
  )!;
  const view = (await connect(row.id)).views[0];
  assert.ok(!Object.hasOwn(view.threads[row.id]!, "chatImport"));
  assert.deepEqual(
    view.entries.changed.map(([, e]) => "text" in e && e.text),
    ["Recovered"],
  );
});

test(
  "disconnect while SQLite is saving publishes one chat and retry skips it",
  { timeout: 60_000 },
  async (t) => {
    const { root } = await primary.request({ type: "projects" });
    const dataDir = join(root, "disconnect-profile");
    mkdirSync(dataDir);
    const options = { dataDir, codexScript: "chat-import.ts", codexFlag: "--read-only" };
    await restartAfter(0, options);
    const client = await connect();
    const list = { type: "listChatImports", root, provider: "codex" } as const;
    const { listingId } = await client.request(list);
    const command = { type: "importChat", listingId, sessionId: "chat-5" } as const;
    using db = new DatabaseSync(join(dataDir, "tuki.sqlite3"));
    const reads = join(root, "reads.txt");
    writeFileSync(reads, "");
    db.exec("BEGIN IMMEDIATE");
    const pending = client.request(command).catch((error: Error) => error.message);
    try {
      // Agent reads leave the hub free. Wait until the save holds the hub lock.
      await t.waitFor(
        async () => {
          assert.equal(readFileSync(reads, "utf8").trim(), command.sessionId);
          const probe = primary.request({ type: "agents" });
          assert.ok(await Promise.race([probe.then(() => false), delay(250, true)]));
        },
        { timeout: 10_000 },
      );
      const dropped = client.close();
      await Promise.race([dropped, delay(500)]);
    } finally {
      db.exec("ROLLBACK");
    }
    assert.match(String(await pending), /Viewer closed/);
    const check = async () => {
      const saved = Object.values((await connect()).views[0].threads);
      assert.equal(saved.filter((thread) => thread.sessionId === "chat-5").length, 1);
      const refreshed = await primary.request(list);
      assert.equal(await primary.request({ ...command, listingId: refreshed.listingId }), false);
    };
    await check();
    await restartAfter(0, options);
    await check();
  },
);
