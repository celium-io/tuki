import { test } from "node:test";
import assert from "node:assert/strict";
import { useServer, connect, primary, restartAfter, thread } from "@tuki/testing/workspace-rpc";

useServer();

test("stashed text survives restart and stale viewers cannot lose a draft or another stash", async (t) => {
  const id = primary.views[0].selected;
  const { act } = thread(primary, id);
  const other = thread(await connect(id), id);
  await assert.rejects(act({ type: "stashPrompt", draft: "" }), /32 KB/);
  const oversized = "é".repeat(16001);
  await act({ type: "setDraft", draft: oversized });
  await assert.rejects(act({ type: "stashPrompt", draft: oversized }), /32 KB/);
  assert.equal((await connect(id)).views[0].threads[id]?.draft, oversized);
  const draft = "Review **the patch**";
  await act({ type: "attachImages", images: [{ mimeType: "text/plain", data: "YWJj" }] });
  await Promise.all([act({ type: "setDraft", draft }), act({ type: "stashPrompt", draft })]);
  await t.waitFor(() =>
    assert.ok(primary.views.slice(1).some((v) => v.threads?.[id]?.draft === "")),
  );
  const first = (await connect(id)).views[0];
  assert.equal(first.outbox.images[0]?.data, "YWJj");
  const entry = first.outbox.stash?.[0];
  assert.ok(entry);
  assert.equal(entry.text, draft);
  assert.equal(first.entries.length, 0);
  assert.ok(!JSON.stringify(first.threads).includes("the patch"));
  await act({ type: "setDraft", draft: "keep" });
  await assert.rejects(other.act({ type: "stashPrompt", draft }), /changed/);
  await assert.rejects(
    other.act({ type: "restoreStashedPrompt", draft: "", id: entry.id }),
    /changed/,
  );
  assert.equal((await connect(id)).views[0].threads[id]?.draft, "keep");
  await act({ type: "stashPrompt", draft: "keep" });
  await restartAfter(Date.now());
  const fresh = await connect(id);
  const { act: edit } = thread(fresh, id);
  const [second, old] = fresh.views[0].outbox.stash ?? [];
  assert.ok(second && old);
  assert.deepEqual(old, entry);
  assert.notEqual(second.id, entry.id);
  const stale = thread(await connect(id), id);
  await edit({ type: "deleteStashedPrompt", id: old.id });
  await assert.rejects(stale.act({ type: "deleteStashedPrompt", id: old.id }), /no longer/);
  await assert.rejects(
    stale.act({ type: "restoreStashedPrompt", id: old.id, draft: "" }),
    /no longer/,
  );
  await edit({ type: "setDraft", draft: "before" });
  await edit({ type: "restoreStashedPrompt", draft: "before", id: second.id });
  const result = (await connect(id)).views[0];
  assert.equal(result.threads[id]?.draft, "before\n\nkeep");
  assert.deepEqual(result.outbox.stash, [second]);
  assert.deepEqual(result.outbox.images, first.outbox.images);
  assert.deepEqual(result.outbox.queue, []);
  const { root } = await fresh.request({ type: "projects" });
  await fresh.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  await assert.rejects(edit({ type: "deleteStashedPrompt", id: second.id }), /Select this thread/);
});
