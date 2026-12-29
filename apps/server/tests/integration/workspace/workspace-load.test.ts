import { test } from "node:test";
import assert from "node:assert/strict";
import type { ThreadAction } from "@tuki/protocol";
import { useServer, connect, primary, type RpcClient } from "@tuki/testing/workspace-rpc";

useServer();

test(
  "concurrent viewers make progress without broadcasting attachments on each edit",
  { timeout: 30000 },
  async (t) => {
    const threadId = primary.views[0].selected;
    const act = (viewer: RpcClient, action: ThreadAction) =>
      viewer.request({ type: "thread", threadId, action });
    const image = { mimeType: "image/png", data: "A".repeat(1024 * 1024) };
    await act(primary, { type: "attachImages", images: [image] });
    const viewers = await Promise.all(Array.from({ length: 12 }, () => connect(threadId)));
    const original = viewers[0]!.views[0].outbox.images;
    assert.equal(original[0]?.data, image.data);
    const start = performance.now();
    let conflicts = 0;
    // Each synthetic writer deliberately chooses to replace the latest
    // revision after a conflict. Keep the same 240 successful writes.
    async function write(viewer: RpcClient, draft: string) {
      for (let attempt = 0; attempt <= 240; attempt++) {
        try {
          await act(viewer, { type: "setDraft", draft });
          return;
        } catch (error) {
          assert.ok(error instanceof Error && "code" in error && error.code === "draftChanged");
          conflicts++;
        }
      }
      assert.fail("Every retry should observe a newer draft revision");
    }
    await Promise.all(
      viewers.map(async (viewer, index) => {
        for (let i = 0; i < 20; i++) await write(viewer, "writer " + index + " revision " + i);
      }),
    );
    const draft = "All writers finished";
    await write(primary, draft);
    t.diagnostic(conflicts + " conflicting attempts");
    // Later patches can omit an unchanged thread. A null deletion still counts.
    await t.waitFor(
      () => {
        for (const { views } of viewers) {
          const latest = views.findLast((view) => view.threads?.[threadId] !== undefined);
          assert.equal(latest?.threads?.[threadId]?.draft, draft);
        }
      },
      { timeout: 10000 },
    );
    const elapsed = performance.now() - start;
    const sizes = viewers.flatMap(({ views }) =>
      views.slice(1).map((view) => Buffer.byteLength(JSON.stringify(view))),
    );
    const maximum = Math.max(...sizes);
    t.diagnostic(
      "240 concurrent edits across 12 viewers in " +
        Math.round(elapsed) +
        " ms, largest patch " +
        maximum +
        " bytes",
    );
    assert.ok(elapsed < 15000, "15 second shared workspace progress budget exceeded");
    assert.ok(maximum < 2048, "draft patches must stay below 2 KiB");
    for (const { views } of viewers)
      assert.deepEqual(views.findLast((view) => view.outbox)?.outbox?.images, original);
    const reopened = (await connect(threadId)).views[0];
    assert.equal(reopened.threads[threadId]?.draft, draft);
    assert.deepEqual(reopened.outbox.images, original);
  },
);
