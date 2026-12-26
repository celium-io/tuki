import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { useServer, connect } from "@tuki/testing/workspace-rpc";

useServer();

test("project search returns only message excerpts in the selected working folder", async () => {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  async function seed(fields: Record<string, unknown>, text: string) {
    const id = crypto.randomUUID();
    const entries = [
      { type: "user", text },
      { type: "agent", text: "North ridge" },
      { type: "tool", text: "hidden ridge" },
    ].map((entry, position) => ({ ...entry, position, threadId: id }));
    await client.request({
      type: "importThread",
      data: {
        thread: {
          id,
          workspace: root,
          provider: "claude",
          title: "Notes",
          draft: "hidden ridge",
          ...fields,
        },
        entries,
        usage: [],
      },
    });
    return id;
  }
  using otherFolder = mkdtempDisposableSync(join(tmpdir(), "tuki-search-"));
  await seed({ workspace: otherFolder.path }, "hidden ridge");
  const id = await seed({}, "South Ridge");
  const other = await seed({}, "⛰".repeat(500) + "ridge" + "界".repeat(500));
  await seed({ archived: true }, "hidden ridge");
  await seed({ sideChat: true, parentId: id }, "hidden ridge");
  await client.request({
    type: "thread",
    threadId: id,
    action: { type: "selectThread" },
  });
  const search = {
    type: "searchMessages",
    threadId: id,
    root,
    query: " RiDge ",
  } as const;
  const hits = await client.request(search);
  assert.ok(Array.isArray(hits));
  assert.equal(hits.length, 4);
  assert.deepEqual(
    hits.filter((hit) => hit.threadId === id),
    [
      { threadId: id, position: 1, excerpt: "North ridge" },
      { threadId: id, position: 0, excerpt: "South Ridge" },
    ],
  );
  const long = hits.find((hit) => hit.threadId === other && hit.position === 0);
  assert.ok(long);
  assert.equal(long.excerpt, "⛰".repeat(36) + "ridge" + "界".repeat(64));
  assert.ok(long.excerpt.length < 200);
  await assert.rejects(client.requestRaw({ ...search, threadId: other }), /changed/);
  await assert.rejects(client.requestRaw({ ...search, root: root + "-other" }), /changed/);
  for (const query of [" ", "x".repeat(201)]) {
    await assert.rejects(client.requestRaw({ ...search, query }), /search text/i);
  }
  await assert.rejects(client.requestRaw({ ...search, query: 1 }), /Invalid workspace command/);
});
