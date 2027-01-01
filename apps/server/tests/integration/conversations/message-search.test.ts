import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { useServer, connect } from "@tuki/testing/workspace-rpc";

useServer();

test("project search returns only message excerpts in the selected working folder", async (t) => {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  async function seed(fields: Record<string, unknown>, text: string) {
    const id = crypto.randomUUID();
    const entries = [
      { type: "user", text },
      { type: "agent", text: "North ridge" },
      { type: "tool", text: "hidden ridge" },
      { type: "user", wakeId: "completion:map", text: "hidden ridge completion" },
      { type: "user", wakeId: "question:map", text: "hidden ridge question" },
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
  const foreign = await seed({ workspace: otherFolder.path }, "hidden ridge");
  const id = await seed({}, "South Ridge");
  const other = await seed({}, "⛰".repeat(500) + "ridge" + "界".repeat(500));
  await seed({ archived: true }, "hidden ridge");
  await seed({ sideChat: true, parentId: id }, "hidden ridge");
  await client.request({
    type: "thread",
    threadId: id,
    action: { type: "selectThread" },
  });
  await t.waitFor(() => assert.equal(client.views.at(-1)?.selected, id));
  const viewer = await connect(id);
  t.after(() => viewer.close());
  const summaries = viewer.views[0].threads;
  assert.equal(summaries[id]?.promptPreview, "South Ridge");
  assert.equal(Array.from(summaries[other]!.promptPreview!).length, 80);
  assert.ok(summaries[foreign]);
  assert.equal(summaries[foreign].promptPreview, undefined);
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
  await client.request({ type: "continueThread", parentId: id, provider: "claude" });
  await t.waitFor(() => assert.notEqual(client.views.at(-1)?.selected, id));
  const child = client.views.at(-1)!.selected;
  const { parentId, draft } = (await connect(child)).views[0].threads[child]!;
  assert.equal(parentId, id);
  assert.match(draft, /user: South Ridge/);
  assert.doesNotMatch(draft, /hidden ridge/);
});

test("scoped search pages visible messages and distinguishes metadata from messages", async (t) => {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  using project = mkdtempDisposableSync(join(tmpdir(), "tuki-atlas-"));
  async function seed(fields: Record<string, unknown>, count: number) {
    const id = crypto.randomUUID();
    await client.request({
      type: "importThread",
      data: {
        thread: { id, workspace: root, provider: "claude", title: "Field notes", ...fields },
        entries: Array.from({ length: count }, (_, position) => ({
          position,
          threadId: id,
          type: "user",
          text: "footbridge " + position,
        })),
        usage: [],
      },
    });
    return id;
  }
  const local = await seed({}, 40);
  const parent = await seed({ workspace: project.path, title: "Alpine maps" }, 1);
  const side = await seed(
    {
      workspace: project.path,
      parentId: parent,
      sideChat: true,
      archived: true,
      githubLinks: [
        {
          kind: "pull",
          repo: "example/trails",
          id: "42",
          title: "Map legend",
          revision: "1",
          watching: false,
          status: "open",
        },
      ],
    },
    81,
  );
  await client.request({ type: "thread", threadId: local, action: { type: "selectThread" } });
  await t.waitFor(() => assert.equal(client.views.at(-1)?.selected, local));
  const search = {
    type: "searchThreads",
    threadId: local,
    root,
    scope: "project",
    query: "footbridge",
  } as const;
  const page = await client.request(search);
  assert.equal(page.hits.length, 40);
  assert.ok(page.hits.every((hit) => hit.threadId === local));
  assert.equal(page.next, undefined);
  const other = await client.request({ ...search, scope: "all", query: "Alpine" });
  assert.deepEqual(other.hits, [
    { threadId: parent, source: { kind: "title" }, excerpt: "Alpine maps" },
  ]);
  const archived = { ...search, scope: "archived" } as const;
  const first = await client.request(archived);
  assert.equal(first.hits.length, 40);
  assert.ok(first.next);
  const secondViewer = await connect(local);
  t.after(() => secondViewer.close());
  await assert.rejects(secondViewer.request({ ...archived, cursor: first.next }), /Search changed/);
  await assert.rejects(client.request({ ...search, cursor: first.next }), /Search changed/);
  await assert.rejects(
    client.request({ ...archived, query: "legend", cursor: first.next }),
    /Search changed/,
  );
  const second = await client.request({ ...archived, cursor: first.next });
  assert.ok(second.next);
  await assert.rejects(client.request({ ...archived, cursor: first.next }), /Search changed/);
  const last = await client.request({ ...archived, cursor: second.next });
  assert.equal(last.next, undefined);
  assert.deepEqual(
    [...first.hits, ...second.hits, ...last.hits],
    Array.from({ length: 81 }, (_, i) => ({
      threadId: side,
      source: { kind: "message", position: 80 - i },
      excerpt: "footbridge " + (80 - i),
    })),
  );
  for (const query of ["#42", "map legend"]) {
    const pull = await client.request({ ...archived, query });
    assert.deepEqual(pull.hits, [
      { threadId: side, source: { kind: "pullRequest" }, excerpt: "example/trails#42 Map legend" },
    ]);
  }
  await assert.rejects(
    client.requestRaw({ ...search, scope: "everything" }),
    /Invalid workspace command/,
  );
  await assert.rejects(client.requestRaw({ ...search, cursor: 3 }), /Invalid workspace command/);
  await assert.rejects(client.request({ ...search, threadId: parent }), /changed/);
  await assert.rejects(client.request({ ...search, root: project.path }), /changed/);
  await secondViewer.request({
    type: "thread",
    threadId: side,
    action: { type: "setArchived", archived: false },
  });
  await assert.rejects(
    client.request({
      type: "thread",
      threadId: side,
      action: { type: "selectMessage", position: 0, excerpt: "footbridge 0", archived: true },
    }),
    /message changed/i,
  );
  assert.equal(client.views.at(-1)?.selected, local);
  assert.deepEqual((await client.request(archived)).hits, []);
});
