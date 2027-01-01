import { test } from "node:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import type { ThreadAction } from "@tuki/protocol";
import {
  useServer,
  connect,
  primary,
  profileDir,
  restartAfter,
  thread,
  type View,
} from "@tuki/testing/workspace-rpc";

useServer();

test("side chats isolate the live parent, context, tabs and returned draft", async (t) => {
  const { views, request } = primary;
  const parentId = views[0].selected;
  const act = (threadId: string, action: ThreadAction) => thread(primary, threadId).act(action);
  const wait = async (predicate: (view: View) => unknown) => {
    await t.waitFor(() => assert.ok(views.some(predicate), String(predicate)), {
      timeout: 15000,
    });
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
  const review = async () => {
    const { threads } = (await connect(parentId)).views[0];
    const parent = threads[parentId]!;
    return {
      type: "returnToParent",
      childId: id,
      answerRevision: threads[id]!.answerRevision!,
      draftRevision: parent.draftRevision!,
      reviewed: {
        draft: parent.draft,
        provider: parent.provider,
        files: parent.draftFiles ?? [],
        attachmentIds: parent.draftAttachmentIds ?? [],
      },
    } as const;
  };
  const attempt = await review();
  assert.ok(attempt.answerRevision);
  await assert.rejects(
    primary.requestRaw({
      type: "thread",
      threadId: parentId,
      action: { type: "returnToParent", childId: id },
    }),
    /Invalid workspace command/,
  );
  await assert.rejects(act(parentId, { ...attempt, answerRevision: "outdated" }), /answer changed/);
  await assert.rejects(act(parentId, { ...attempt, childId: next }), /answer/);
  await act(parentId, attempt);
  await assert.rejects(
    other.request({ type: "thread", threadId: parentId, action: attempt }),
    /draft changed/,
  );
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
  const original = await review();
  await act(parentId, { type: "setDraft", draft: "Other notes" });
  await act(parentId, { type: "setDraft", draft: original.reviewed.draft });
  await assert.rejects(act(parentId, original), /draft changed/);

  const tagged = "🗺️ @Exp details";
  await act(parentId, { type: "setDraft", draft: tagged });
  const beforeUpload = await review();
  await act(parentId, {
    type: "attachImages",
    images: [{ mimeType: "image/png", data: "YWJj" }],
    insertion: { draft: tagged, at: tagged.length },
  });
  await assert.rejects(act(parentId, beforeUpload), /draft changed/);
  const withFile = await review();
  assert.equal(withFile.reviewed.files.length, 1);
  await assert.rejects(act(parentId, { ...withFile, mentionAt: 1 }), /mention position/);
  const mention = { ...withFile, mentionAt: tagged.indexOf("@") };
  using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
  db.exec(`CREATE TRIGGER refuse_answer BEFORE INSERT ON threads
    WHEN json_extract(NEW.data, '$.draft') LIKE '%From Explain it%'
    BEGIN SELECT RAISE(ABORT, 'write refused'); END`);
  await assert.rejects(act(parentId, mention), /Could not save your draft/);
  assert.deepEqual(await review(), withFile);
  db.exec("DROP TRIGGER refuse_answer");
  db.close();
  await act(parentId, mention);
  const after = (await connect(parentId)).views[0];
  assert.equal(after.threads[parentId]?.draft, "🗺️  details\n\nFrom Explain it\n" + answer.text);
  assert.deepEqual(after.threads[parentId]?.draftFiles, [
    { id: after.outbox.images[0]!.id, at: tagged.length - 4 },
  ]);

  const beforeTurn = await review();
  await act(id, { type: "submit", text: "approval" });
  const pending = await wait((v) => v.side?.selected === id && v.side.chat?.permissions.length);
  await assert.rejects(act(parentId, beforeTurn), /No finished answer/);
  await act(id, {
    type: "respond",
    requestId: pending.side!.chat!.permissions[0]!.requestId,
    optionId: "once",
  });
  await wait(
    (v) =>
      v.threads?.[id]?.answerRevision && v.threads[id].answerRevision !== beforeTurn.answerRevision,
  );
  await assert.rejects(act(parentId, beforeTurn), /answer changed/);
  assert.equal(
    (await connect(parentId)).views[0].threads[parentId]?.draft,
    beforeTurn.reviewed.draft,
  );
  const blank = await create("");
  await assert.rejects(
    primary.requestRaw({ type: "closeSideChat", threadId: blank }),
    /Invalid workspace command/,
  );
  await other.request({ type: "discardUnusedSideChat", threadId: blank });
  await watch(blank);
  await request({ type: "discardUnusedSideChat", threadId: blank });
  await assert.rejects(watch(blank), /Unknown thread/);
  await act(next, { type: "setDraft", draft: "Still editing" });
  await request({ type: "discardUnusedSideChat", threadId: next });
  await watch(next);
  await wait((v) => v.threads?.[next]?.draft === "Still editing");
  await assert.rejects(
    request({
      type: "newSideChat",
      parentId,
      draft: "Old",
      command: "/side Old",
    }),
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

test("one viewer watches two chats and drops authority when a tab disappears", async (t) => {
  await restartAfter(0);
  const parentId = primary.views[0].selected;
  const create = (draft: string) =>
    primary.request({ type: "newSideChat", parentId, draft, command: null });
  const first = await create("First");
  const second = await create("Second");
  const viewer = await connect(parentId);
  const watch = (threadId: string, otherThreadId?: string) =>
    viewer.request({ type: "watchThread", threadId, otherThreadId });
  await watch(first, second);
  await t.waitFor(() =>
    assert.ok(
      viewer.views.some(
        (v) =>
          v.side?.selected === first &&
          v.otherSide?.selected === second &&
          v.side.chat &&
          v.otherSide.chat,
      ),
    ),
  );
  await assert.rejects(watch(second, second), /different conversations/);
  await assert.rejects(watch(second, parentId), /beside itself/);
  await assert.rejects(watch(second, "unknown"), /Unknown thread/);
  const start = viewer.views.length;
  await thread(viewer, second).act({
    type: "submit",
    text: "Review the orchard",
  });
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views
          .slice(start)
          .some(
            (v) =>
              v.side?.selected === first &&
              v.otherSide?.selected === second &&
              v.otherSide.entries?.changed.some(
                ([, e]) =>
                  e.type === "agent" &&
                  e.threadId === second &&
                  e.text.includes("Review the orchard"),
              ),
          ),
      ),
    { timeout: 15000 },
  );
  assert.ok(primary.views.every((v) => !v.otherSide && !v.side));
  await watch(first);
  await assert.rejects(
    thread(viewer, second).act({ type: "removeQueued", id: "previous" }),
    /Select this thread/,
  );
  await thread(viewer, first).act({ type: "submit", text: "Review the lake" });
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some(
          (v) =>
            !v.otherSide &&
            v.side?.selected === first &&
            v.side.entries?.changed.some(
              ([, e]) => e.type === "agent" && e.text.includes("Review the lake"),
            ),
        ),
      ),
    { timeout: 15000 },
  );
});

test("a published board alone keeps a side chat across close and restart", async () => {
  await restartAfter(0);
  const parentId = primary.views[0].selected;
  const threadId = await primary.request({
    type: "newSideChat",
    parentId,
    draft: "",
    command: null,
  });
  const watch = () => primary.request({ type: "watchThread", threadId });
  const elements = [
    {
      type: "rectangle",
      id: "lake",
      x: 10,
      y: 20,
      width: 120,
      height: 60,
      version: 1,
    },
  ];
  await watch();
  await primary.request({
    type: "board",
    threadId,
    action: { type: "publish", elements },
  });
  await primary.request({ type: "discardUnusedSideChat", threadId });
  await restartAfter(0);
  await watch();
  const saved = await primary.request({
    type: "board",
    threadId,
    action: { type: "read" },
  });
  assert.deepEqual(saved.elements, elements);
});

test("a second viewer can leave a private side chat and come back after the creator closes it", async (t) => {
  await restartAfter(0);
  const parentId = primary.views[0].selected;
  const create = () =>
    primary.request({
      type: "newSideChat",
      parentId,
      draft: "",
      command: null,
    });
  const threadId = await create();
  const neighbor = await create();
  const other = await connect(parentId, true);
  await other.request({ type: "watchThread", threadId });
  await t.waitFor(() => assert.ok(other.views.some((view) => view.side?.selected === threadId)));
  await other.request({ type: "watchThread", threadId: null });
  await other.close();
  await primary.request({ type: "discardUnusedSideChat", threadId });
  await primary.request({ type: "discardUnusedSideChat", threadId: neighbor });
  const reopened = await connect(parentId, true);
  await reopened.request({ type: "watchThread", threadId });
  await assert.rejects(
    reopened.request({ type: "watchThread", threadId: neighbor }),
    /Unknown thread/,
  );
});
