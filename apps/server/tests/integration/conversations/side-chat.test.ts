import { test } from "node:test";
import assert from "node:assert/strict";
import type { ThreadAction } from "@tuki/protocol";
import { useServer, connect, primary, type View } from "@tuki/testing/workspace-rpc";

useServer();

test("side chats isolate the live parent, context, tabs and returned draft", async (t) => {
  const { views, request } = primary;
  const parentId = views[0].selected;
  const act = (threadId: string, action: ThreadAction) =>
    request({ type: "thread", threadId, action });
  const wait = async (predicate: (view: View) => unknown) => {
    await t.waitFor(() => assert.ok(views.some(predicate), String(predicate)), { timeout: 15000 });
    return views.find(predicate)!;
  };
  const watch = (threadId: string) => request({ type: "watchThread", threadId });
  const create = (draft: string): Promise<string> =>
    request({ type: "newSideChat", parentId, draft, command: null });
  await act(parentId, { type: "submit", text: "approval" });
  const waiting = await wait((v) => v.chat?.permissions.length === 1);
  const permission = waiting.chat?.permissions[0];
  assert.ok(permission);
  await act(parentId, { type: "setDraft", draft: "Keep this" });
  const other = await connect(parentId);
  const id = await create("Quoted text");
  await watch(id);
  const opened = await wait((v) => v.side?.selected === id);
  assert.equal(opened.selected, parentId);
  assert.deepEqual(opened.side?.chat?.permissions, []);
  const meta = (await wait((v) => v.threads?.[id])).threads?.[id];
  assert.ok(meta);
  assert.equal(meta.sideChat, true);
  assert.equal(meta.parentId, parentId);
  assert.equal(meta.draft, "Quoted text");
  assert.ok(!("sideContext" in meta));
  await act(id, { type: "submit", text: "Explain it" });
  const response = (v: View) => v.side?.entries?.changed.find(([, e]) => e.type === "agent");
  const answer = response(await wait(response))?.[1];
  assert.equal(answer?.type, "agent");
  assert.equal(answer.threadId, id);
  assert.match(answer.text, /user: approval[\s\S]*Explain it/);
  assert.doesNotMatch(answer.text, /Keep this/);
  await wait((v) => v.threads?.[id]?.busy === false && v.threads[id].title === "Explain it");
  assert.ok(other.views.every((v) => !v.side));
  assert.ok(views.every((v) => v.selected === parentId));
  const next = await create("");
  await watch(next);
  const second = await wait((v) => v.side?.selected === next);
  assert.equal(second.side?.entries?.length, 0);
  views.splice(0);
  await watch(id);
  const reopened = await wait((v) => v.side?.selected === id);
  assert.deepEqual(
    reopened.side?.entries?.changed.map(([, e]) => "text" in e && e.text),
    ["Explain it", answer.text],
  );
  await act(parentId, { type: "returnToParent", childId: id });
  await wait(
    (v) => v.threads?.[parentId]?.draft === "Keep this\n\nFrom Explain it\n" + answer.text,
  );
  assert.equal(
    (await connect(parentId)).views[0].chat.permissions[0]?.requestId,
    permission.requestId,
  );
  await act(parentId, {
    type: "respond",
    requestId: permission.requestId,
    optionId: "once",
  });
  await wait((v) => v.threads?.[parentId]?.busy === false);
  const blank = await create("");
  await request({ type: "closeSideChat", threadId: blank });
  await assert.rejects(watch(blank), /Unknown thread/);
  await act(next, { type: "setDraft", draft: "Still editing" });
  await other.request({ type: "closeSideChat", threadId: next });
  await watch(next);
  await wait((v) => v.threads?.[next]?.draft === "Still editing");
  await assert.rejects(
    request({ type: "newSideChat", parentId, draft: "Old", command: "/side Old" }),
    /command changed/,
  );
  await act(parentId, { type: "setArchived", archived: true });
  await wait((v) => v.threads?.[id]?.archived && v.threads?.[next]?.archived);
  await assert.rejects(watch(id), /archived/);
  await act(parentId, { type: "setArchived", archived: false });
  await wait((v) => v.threads?.[id]?.archived === false && v.threads?.[next]?.archived === false);
  await act(parentId, { type: "deleteThread" });
  await wait((v) => v.threads?.[id] === null && v.threads?.[next] === null);
  await assert.rejects(watch(id), /Unknown thread/);
});
