import { test } from "node:test";
import assert from "node:assert/strict";
import { useServer, connect, primary, thread } from "@tuki/testing/workspace-rpc";

useServer();

test("only the owner can keep and reopen a blank composer while dictating", async (t) => {
  const owner = await connect();
  const previous = owner.views[0].selected;
  const id = await owner.request({ type: "newScratch", provider: null, draft: "" });
  await t.waitFor(() => assert.equal(owner.views.at(-1)?.selected, id));
  const blank = thread(owner, id);
  const hold = { type: "holdComposer", held: true } as const;
  await blank.act(hold);
  await thread(owner, previous).act({ type: "selectThread" });
  await t.waitFor(() => assert.equal(owner.views.at(-1)?.selected, previous));
  const root = owner.views.find((v) => v.threads?.[id])?.threads?.[id]?.workspace;
  assert.ok(root);
  const folders = owner.views.findLast((v) => v.projectFolders)?.projectFolders;
  assert.ok(folders?.some((f) => f.root === root));
  const observer = await connect(id);
  assert.notEqual(observer.views[0].selected, id);
  assert.equal(observer.views[0].threads[id], undefined);
  assert.ok(!observer.views[0].projectFolders.some((f) => f.root === root));
  await assert.rejects(thread(observer, id).act(hold), /another viewer/);
  await blank.act({ type: "selectThread" });
  await blank.act({ type: "holdComposer", held: false });
  const start = owner.views.length;
  await thread(owner, previous).act({ type: "selectThread" });
  await t.waitFor(() =>
    assert.ok(owner.views.slice(start).some((view) => view.threads?.[id] === null)),
  );
  await assert.rejects(blank.act(hold), /unknown thread/i);
  assert.ok(observer.views.every((view) => !view.threads?.[id]));
});

test("a delayed insertion checks text, file positions and sends before changing a shared draft", async () => {
  const id = primary.views[0].selected;
  const writer = thread(primary, id);
  const other = thread(await connect(id), id);
  const saved = async () => (await connect(id)).views[0].threads[id]!;
  const draft = "🌱 plan";
  const insert = {
    type: "insertDraftText",
    insertion: { draft, at: 2 },
    draftFiles: [],
    draftGeneration: 0,
    text: " garden",
  } as const;
  const apply = (action: object) => writer.actRaw({ ...insert, ...action });
  await other.act({ type: "setDraft", draft: "Newer" });
  await assert.rejects(apply({}), /draft changed/i);
  assert.equal((await saved()).draft, "Newer");
  await other.act({ type: "setDraft", draft });
  await assert.rejects(apply({ insertion: { draft, at: 1 } }), /position/i);
  await assert.rejects(apply({ draftGeneration: null }), /Invalid workspace command/);
  await assert.rejects(apply({ text: "x".repeat(32000) }), /32 KB/);
  await other.act({ type: "submit", text: draft });
  await other.act({ type: "setDraft", draft });
  await assert.rejects(apply({}), /draft changed/i);
  await other.act({
    type: "attachImages",
    images: [{ name: "note.txt", mimeType: "text/plain", data: "QQ==" }],
    insertion: { draft, at: 2 },
  });
  await assert.rejects(apply({ draftGeneration: 1 }), /draft changed/i);
  const files = (await saved()).draftFiles!;
  assert.equal(files[0]?.at, 2);
  const action = {
    ...insert,
    draftGeneration: 1,
    draftFiles: files,
    insertion: { draft, at: 2, before: files[0]!.id },
  };
  await writer.act(action);
  await assert.rejects(writer.act(action), /draft changed/i);
  const result = await saved();
  assert.equal(result.draft, "🌱 garden plan");
  assert.deepEqual(result.draftFiles, [{ id: files[0]!.id, at: 9 }]);
});
