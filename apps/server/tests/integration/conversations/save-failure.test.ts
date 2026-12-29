import assert from "node:assert/strict";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  connect,
  primary,
  profileDir,
  requiredChat,
  restartAfter,
  thread,
  useServer,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

function contains(client: RpcClient, text: string) {
  return client.views.some((view) =>
    view.entries?.changed.some(([, entry]) => "text" in entry && entry.text?.includes(text)),
  );
}

function newThread() {
  return primary.request({
    type: "newThread",
    provider: "claude",
    root: profileDir(),
    draft: "",
    parentId: null,
  });
}

test("element feedback saves one marked image with its note or rolls back both", async () => {
  const id = primary.views[0].selected;
  const reviewer = thread(await connect(id), id);
  const editor = thread(await connect(id), id);
  const read = async () => (await connect(id)).views[0];
  const draft = "Keep the route";
  await editor.act({ type: "setDraft", draft });
  await editor.act({
    type: "attachImages",
    images: [{ name: "notes.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft, at: 2 },
  });
  const original = await read();
  const action = {
    type: "appendBrowserFeedback" as const,
    expectedProvider: original.threads[id]!.provider,
    draft,
    draftGeneration: original.threads[id]!.draftGeneration!,
    attachmentIds: original.outbox.images.map((item) => item.id),
    feedback: "Button\nUse full width.",
    image: {
      name: "Button.png",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    },
  };
  await assert.rejects(
    reviewer.actRaw({ ...action, image: undefined }),
    /Invalid workspace command/,
  );
  await assert.rejects(reviewer.act({ ...action, expectedProvider: "other" }), /original thread/);
  await assert.rejects(reviewer.act({ ...action, attachmentIds: [] }), /draft changed/i);
  await assert.rejects(
    reviewer.act({ ...action, image: { ...action.image, data: "QQ==" } }),
    /PNG/,
  );
  await editor.act({ type: "setDraft", draft: "Newer" });
  await assert.rejects(reviewer.act(action), /draft changed/i);
  assert.equal((await read()).threads[id]!.draft, "Newer");
  await editor.act({ type: "setDraft", draft });
  const unchanged = await read();
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
    db.exec(
      "CREATE TRIGGER refuse_feedback BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    try {
      await assert.rejects(reviewer.act(action));
    } finally {
      db.exec("DROP TRIGGER refuse_feedback");
    }
  }
  const failed = await read();
  assert.equal(failed.threads[id]!.draft, draft);
  assert.deepEqual(failed.outbox.images, original.outbox.images);
  await reviewer.act(action);
  await assert.rejects(reviewer.act(action), /draft changed/i);
  await assert.rejects(
    editor.act({ type: "setDraft", draft: "Late edit", draftGeneration: action.draftGeneration }),
    /consumed/,
  );
  await restartAfter(0);
  const reopened = await read();
  assert.equal(reopened.threads[id]!.draft, draft + "\n\n" + action.feedback);
  assert.deepEqual(reopened.threads[id]!.draftFiles, unchanged.threads[id]!.draftFiles);
  assert.deepEqual(
    reopened.outbox.images.map((item) => item.data),
    ["QQ==", action.image.data],
  );
  assert.deepEqual(reopened.outbox.queue, []);
});

for (const failure of ["busy", "refused"]) {
  test(`a ${failure} final save publishes and persists the agent disconnect`, async (t) => {
    const root = profileDir();
    const gate = join(root, ".hold-disconnect");
    const id = await newThread();
    writeFileSync(gate, "");
    await thread(primary, id).act({ type: "submit", text: "disconnect mid-answer" });
    const clients = [await connect(id), await connect(id)];
    await t.waitFor(
      () => {
        for (const client of clients) {
          assert.equal(requiredChat(client, id).status, "working");
          assert.ok(contains(client, "Partial reply before disconnect"));
        }
      },
      { timeout: 15_000 },
    );
    using db = new DatabaseSync(join(root, "tuki.sqlite3"));
    db.exec("PRAGMA busy_timeout=5000");
    if (failure === "busy") {
      db.exec("BEGIN IMMEDIATE");
      unlinkSync(gate);
      await delay(7000);
      db.exec("ROLLBACK");
    } else {
      db.exec(`CREATE TRIGGER refuse_disconnect BEFORE INSERT ON threads WHEN json_extract(NEW.data, '$.running') = 0
      BEGIN SELECT RAISE(ABORT, 'private failure detail'); END`);
      unlinkSync(gate);
      await t.waitFor(
        () => {
          for (const client of clients) assert.equal(requiredChat(client, id).status, "idle");
        },
        { timeout: 5000 },
      );
      for (const client of clients) assert.ok(contains(client, "could not save"));
      db.exec("DROP TRIGGER refuse_disconnect");
      await thread(primary, id).act({ type: "setDraft", draft: "Kept edit" });
    }
    await t.waitFor(
      () => {
        for (const client of clients) assert.equal(requiredChat(client, id).status, "idle");
        const row = db
          .prepare("SELECT json_extract(data,'$.running') AS running FROM threads WHERE id = ?")
          .get(id);
        assert.equal(row?.running, 0);
      },
      { timeout: 5000 },
    );
    db.close();
    await restartAfter(0);
    const restored = await connect(id);
    assert.ok(contains(restored, "Partial reply before disconnect"));
    assert.equal(
      restored.views[0].entries.changed.filter(([, entry]) => entry.type === "user").length,
      1,
    );
    assert.equal(restored.views[0].threads[id]?.busy, false);
  });
}

for (const failure of ["busy", "refused mid-answer", "refused on completion"]) {
  test(`save ${failure} keeps the answer and queued message recoverable`, async (t) => {
    const root = profileDir();
    const gate = join(root, ".hold-code");
    const id = await newThread();
    const { act } = thread(primary, id);
    const submit = (text: string) => act({ type: "submit", text });
    const wait = (check: () => void) => t.waitFor(check, { timeout: 15_000 });
    writeFileSync(gate, "");
    await submit("Stream a sample function");
    const observer = await connect(id);
    await wait(() => assert.ok(contains(observer, "const part31")));
    await submit("report context guidance");
    const queued = (await connect(id)).views[0].outbox.queue;
    assert.equal(queued[0]?.text, "report context guidance");
    using db = new DatabaseSync(join(root, "tuki.sqlite3"));
    db.exec("PRAGMA busy_timeout=5000");
    if (failure === "busy") {
      db.exec("BEGIN IMMEDIATE");
      unlinkSync(gate);
      await delay(7000);
      db.exec("ROLLBACK");
      await wait(() => assert.ok(contains(observer, "Finished streaming.")));
    } else {
      // A follow-up must stay in the queue until the last event commits.
      const when =
        failure === "refused on completion" ? "WHEN json_extract(NEW.data, '$.running') = 0" : "";
      db.exec(`CREATE TRIGGER refuse_save BEFORE INSERT ON threads ${when}
        BEGIN SELECT RAISE(ABORT, 'private failure detail'); END`);
      unlinkSync(gate);
      await wait(() => assert.equal(requiredChat(observer, id).status, "idle"));
      assert.ok(contains(observer, "could not save"));
      assert.ok(contains(observer, "Finished streaming."));
      assert.ok(!JSON.stringify(observer.views).includes("private failure detail"));
      const current = (await connect(id)).views[0];
      assert.equal(current.chat.paused, true);
      assert.deepEqual(current.outbox.queue, queued);
      await assert.rejects(
        act({ type: "setDraft", draft: "Kept edit" }),
        /Could not save your draft/,
      );
      db.exec("DROP TRIGGER refuse_save");
      await act({ type: "setDraft", draft: "Kept edit" });
      await act({ type: "resumeQueue" });
    }
    await wait(() => {
      assert.equal(requiredChat(observer, id).status, "ready");
      assert.ok(contains(observer, "Context guidance:"));
    });
    db.close();
    await restartAfter(0);
    const saved = (await connect(id)).views[0];
    assert.deepEqual(saved.outbox.queue, []);
    assert.deepEqual(
      saved.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
      ["Stream a sample function", "report context guidance"],
    );
    if (failure !== "busy") assert.equal(saved.threads[id]?.draft, "Kept edit");
  });
}
