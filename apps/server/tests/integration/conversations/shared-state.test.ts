import { test } from "node:test";
import assert from "node:assert/strict";
import type { ThreadAction } from "@tuki/protocol";
import {
  useServer,
  setupTarget,
  connect,
  requiredChat,
  primary,
  thread,
  type RpcClient,
  type View,
} from "@tuki/testing/workspace-rpc";

useServer();

test("malformed credential responses do not echo input", async () => {
  await assert.rejects(
    primary.requestRaw({
      type: "answerSecret",
      threadId: primary.views[0].selected,
      requestId: "stale",
      value: 123456789,
    }),
    { message: "Invalid credential response." },
  );
});

test("shared approvals, stable queue identity and small draft patches", async (t) => {
  const second = await connect();
  const threadId = primary.views[0].selected;
  const act = (client: RpcClient, action: ThreadAction) =>
    client.request({ type: "thread", threadId, action });
  const submit = (text: string) => act(primary, { type: "submit", text });
  const waitFor = async (client: RpcClient, predicate: (view: View) => unknown) => {
    await t.waitFor(() => assert.ok(client.views.some(predicate)), { timeout: 15000 });
    return client.views.find(predicate)!;
  };
  const setup = { instructions: "Keep this setup", replace: false, directories: [] };
  await act(primary, { type: "setSetup", target: await setupTarget(threadId), setup });
  await assert.rejects(
    thread(primary, threadId).actRaw({ type: "setSetup" }),
    /Invalid workspace command/,
  );
  await assert.rejects(thread(primary, threadId).actRaw({}), /Invalid workspace command/);
  await act(primary, { type: "pin", pinned: true });
  const pinned = await waitFor(second, (v) => v.threads?.[threadId]?.pinned);
  assert.equal(pinned.threads?.[threadId]?.setup?.instructions, setup.instructions);
  await act(primary, { type: "clearSetup", target: await setupTarget(threadId) });
  await waitFor(second, (v) => v.threads?.[threadId]?.setup === null);
  await submit("approval");
  const waiting = await waitFor(second, (v) => v.chat?.permissions.length === 1);
  assert.equal(waiting.threads?.[threadId]?.waiting, true);
  assert.equal(waiting.threads?.[threadId]?.busy, true);
  const requestId = waiting.chat?.permissions[0]?.requestId;
  assert.ok(requestId);
  await assert.rejects(
    act(second, { type: "respond", requestId, optionId: "exit-plan-bypass" }),
    /Invalid permission option/,
  );
  assert.deepEqual((await connect(threadId)).views[0].chat.permissions, waiting.chat?.permissions);
  const { root } = await primary.request({ type: "projects" });
  await second.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  const switched = await waitFor(second, (v) => v.selected !== threadId);
  assert.equal(switched.chat?.permissions.length, 0);
  await assert.rejects(act(second, { type: "deleteThread" }), /Stop this turn/);
  // A single broadcast can cover both edits. The sender still needs the clear
  // even when the previous server snapshot also had an empty draft.
  const before = primary.views.length;
  await Promise.all([act(primary, { type: "setDraft", draft: "first" }), submit("first")]);
  await t.waitFor(() =>
    assert.ok(primary.views.slice(before).some((v) => v.threads?.[threadId]?.draft === "")),
  );
  await submit("second");
  const queued = await waitFor(primary, (v) => v.outbox?.queue.length === 2);
  const [a, b] = queued.outbox?.queue ?? [];
  assert.ok(a?.id && b?.id && a.id !== b.id);
  const remove: ThreadAction = { type: "removeQueued", id: a.id };
  await assert.rejects(act(second, remove), /Select this thread/);
  const stale = await connect(threadId);
  assert.deepEqual(stale.views[0].outbox.queue, [a, b]);
  await act(primary, remove);
  await assert.rejects(act(stale, remove), /no longer queued/);
  const observer = await connect(threadId);
  assert.deepEqual(observer.views[0].outbox.queue, [b]);
  await act(primary, {
    type: "attachImages",
    images: [{ mimeType: "image/png", data: "A".repeat(1048576) }],
  });
  const attached = await waitFor(observer, (v) => v.outbox?.images.length === 1);
  await act(primary, { type: "setDraft", draft: "x" });
  const patch = await waitFor(observer, (v) => v.threads?.[threadId]?.draft === "x");
  assert.deepEqual(Object.keys(patch).sort(), ["selected", "threads"]);
  const bytes = Buffer.byteLength(JSON.stringify({ view: patch }));
  t.diagnostic("Draft update with a 1 MiB encoded attachment: " + bytes + " bytes");
  assert.ok(bytes < 2048);
  const image = attached.outbox?.images[0];
  assert.ok(image);
  await assert.rejects(submit("missing attachment"), /Attachments changed/);
  await act(primary, { type: "submit", text: "with attachment", attachmentIds: [image.id] });
  const sent = await waitFor(observer, (v) => v.outbox?.queue[1]?.text === "with attachment");
  assert.deepEqual(sent.outbox?.images, []);
  const item = sent.outbox?.queue[1];
  assert.ok(item);
  assert.deepEqual(item.images, [{ mimeType: image.mimeType, data: image.data }]);
  await act(primary, { type: "removeQueued", id: item.id });
  await act(primary, { type: "respond", requestId, optionId: "once" });
  await waitFor(
    second,
    (v) =>
      v.threads?.[threadId]?.waiting === false &&
      !v.threads[threadId].busy &&
      v.threads[threadId].sessionId,
  );
  await waitFor(primary, (v) =>
    v.entries?.changed.some(([, e]) => e.type === "agent" && e.text.includes("Received: second")),
  );
  await assert.rejects(
    act(second, { type: "respond", requestId, optionId: "once" }),
    /already resolved/,
  );
});

test("a rejected permission option still lets another viewer deny or cancel", async (t) => {
  const id = primary.views[0].selected;
  const web = await connect(id, true);
  const desktop = thread(primary, id);
  const other = thread(web, id);
  const chat = () => requiredChat(web, id);
  for (const [optionId, receipt] of [
    ["deny", "Permission: deny"],
    [null, "Permission cancelled"],
  ] as const) {
    const start = web.views.length;
    await desktop.act({ type: "submit", text: "approval" });
    await t.waitFor(() => assert.equal(chat().permissions.length, 1));
    const { requestId } = chat().permissions[0]!;
    await assert.rejects(
      desktop.act({ type: "respond", requestId, optionId: "unknown" }),
      /Invalid permission option/,
    );
    assert.deepEqual((await connect(id)).views[0].chat.permissions, chat().permissions);
    await other.act({ type: "respond", requestId, optionId });
    await t.waitFor(() => {
      assert.equal(chat().status, "ready");
      assert.deepEqual(chat().permissions, []);
      assert.ok(
        web.views
          .slice(start)
          .some((v) =>
            v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === receipt),
          ),
      );
    });
  }
});
