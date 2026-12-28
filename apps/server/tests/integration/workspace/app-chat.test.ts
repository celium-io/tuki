import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFileSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AppChat, AppChatAction, AppCommand, AppRows, AppReceipt } from "@tuki/protocol";
import { appPeer } from "@tuki/testing/paths";
import {
  useServer,
  connect,
  primary,
  profileDir,
  restartAfter,
  request,
  requestRaw,
} from "@tuki/testing/workspace-rpc";

useServer();

test("app chat pins the selection, commits a reviewed batch once and keeps the conversation private", async (t) => {
  const app = (action: AppCommand, viewer = primary) => viewer.request({ type: "apps", action });
  await request({ type: "preferences", changes: { labApps: true } });
  const create = async (name: string) => {
    const { id } = (await app({
      type: "createDraft",
      name,
      layout: "list",
      fields: [
        { id: "title", label: "Title", required: true, kind: { type: "text" } },
        { id: "star", label: "Favorite", required: false, kind: { type: "boolean" } },
      ],
    })) as AppReceipt;
    await app({ type: "publish", app: id, revision: 1 });
    return { app: id, published: 1, view: "List" };
  };
  const target = await create("Notebook");
  const second = await create("Private shelf");
  const chat = (action: AppChatAction, viewer = primary) =>
    app({ type: "chat", target, action }, viewer);
  const read = async (viewer = primary) =>
    (await chat({ type: "read", before: null }, viewer)) as AppChat;
  const rows = async () =>
    (
      (await app({
        type: "records",
        target,
        change: { type: "list", trash: false, after: null },
      })) as AppRows
    ).items;
  for (const title of ["A", "B"])
    await app({ type: "records", target, change: { type: "create", fields: { title } } });
  const [first] = await rows();
  assert.ok(first);
  const choice = { id: first.id, revision: 1 };
  const send = (text: string, revision: number, scope: "selected" | "wholeApp" = "selected") =>
    chat({
      type: "send",
      text,
      revision,
      scope,
      selection: [choice],
      agent: "Test assistant",
      model: "Detailed",
    });
  assert.deepEqual((await read()).agents, {});
  await assert.rejects(send("Count", 0), /verified/);
  await assert.rejects(
    requestRaw({
      type: "apps",
      action: { type: "chat", target, action: { type: "send", command: "forbidden" } },
    }),
    /Invalid/,
  );
  const hold = join(profileDir(), ".hold-app-reply");
  process.env.TUKI_TEST_APP_COMMAND = JSON.stringify([process.execPath, appPeer, hold]);
  t.after(() => {
    delete process.env.TUKI_TEST_APP_COMMAND;
  });
  await restartAfter(0);
  const other = await connect(undefined, true);
  t.after(() => other.close());
  async function done() {
    await t.waitFor(
      async () => {
        const state = await read(other);
        assert.ok(!state.pending || state.pending.type === "review");
      },
      { timeout: 15000 },
    );
    return read();
  }
  await send("Count", 0);
  const count = await done();
  assert.equal(count.error, null);
  assert.match(count.history[0]!.answer, /Detailed · 2 records, 1 selected/);
  await chat({ type: "configure", revision: 0, policy: { mode: "fullAuto" } });
  await assert.rejects(
    chat({ type: "configure", revision: 0, policy: { mode: "readOnly" } }),
    /changed/,
  );
  for (const request of ["Both", "Create"]) {
    await send(request, 1);
    const failure = await done();
    assert.match(failure.error ?? "", /failed/);
    assert.equal(failure.failedQuestion, request);
    assert.deepEqual(
      (await rows()).map((r) => r.revision),
      [1, 1],
    );
  }
  await chat({ type: "configure", revision: 1, policy: { mode: "askFirst" } });
  await send("One", 2);
  const preview = (await done()).pending;
  assert.ok(preview?.type === "review");
  assert.equal(preview.changes[0]?.before?.id, first.id);
  assert.equal(preview.changes[0]?.after.fields.star, true);
  assert.equal((await rows())[0]?.revision, 1);
  await chat({ type: "resolve", id: preview.id, approve: false }, other);
  assert.equal((await done()).history.at(-1)?.result.type, "declined");
  await send("One", 2);
  const next = (await done()).pending;
  assert.ok(next?.type === "review");
  await assert.rejects(chat({ type: "resolve", id: preview.id, approve: true }));
  const approve = { type: "resolve", id: next.id, approve: true } as const;
  const results = await Promise.allSettled([chat(approve), chat(approve, other)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual((await done()).history.at(-1)?.result, { type: "saved", count: 1 });
  assert.deepEqual(
    (await rows()).map((r) => r.revision),
    [2, 1],
  );
  await assert.rejects(send("Count", 2), /Selection changed/);
  choice.revision = 2;
  await chat({ type: "configure", revision: 2, policy: { mode: "fullAuto" } });
  // Stop must observe Saving even while the writer is blocked on SQLite.
  writeFileSync(hold, "");
  await send("Both", 3, "wholeApp");
  const active = (await read()).pending;
  assert.ok(active?.type === "working");
  const observer = await connect(undefined, true);
  t.after(() => observer.close());
  {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
    db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    try {
      unlinkSync(hold);
      await t.waitFor(() => assert.ok(observer.views.slice(1).some((v) => v.appsRevision)), {
        timeout: 15000,
      });
      await assert.rejects(chat({ type: "stop", id: active.id }, observer), /already ended/);
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM app_exchanges WHERE id=?").get(active.id)?.n,
        0,
      );
    } finally {
      db.exec("ROLLBACK");
    }
  }
  const saved = await done();
  assert.equal(saved.history.filter((turn) => turn.id === active.id).length, 1);
  assert.deepEqual(saved.history.at(-1)?.result, { type: "saved", count: 2 });
  assert.ok((await rows()).every((r) => r.fields.star));
  choice.revision = (await rows())[0]!.revision;
  await send("Wait", 3);
  const working = (await read()).pending;
  assert.ok(working?.type === "working");
  await assert.rejects(
    app({
      type: "chat",
      target: { ...target, published: 2 },
      action: { type: "stop", id: working.id },
    }),
    /already ended/,
  );
  await chat({ type: "stop", id: working.id });
  assert.equal((await read()).pending, null);
  assert.equal((await read()).failedQuestion, "Wait");
  await assert.rejects(chat({ type: "stop", id: working.id }));
  await assert.rejects(send("Count", 2), /permissions changed/);
  for (let i = 0; i < 7; i++) {
    await send("Count", 3);
    assert.equal((await done()).error, null);
  }
  assert.ok(!JSON.stringify(other.views).includes("previous turns"));
  await restartAfter(0);
  const recent = await read();
  assert.equal(recent.history.length, 10);
  assert.equal(recent.older, true);
  const older = (await chat({ type: "read", before: recent.history[0]!.id })) as AppChat;
  assert.equal(older.older, false);
  assert.deepEqual(older.history, count.history);
  await assert.rejects(
    app({ type: "chat", target: second, action: { type: "read", before: recent.history[0]!.id } }),
  );
  const separate = (await app({
    type: "chat",
    target: second,
    action: { type: "read", before: null },
  })) as AppChat;
  assert.deepEqual(separate.history, []);
  assert.equal(separate.settings.policy.mode, "readOnly");
});
