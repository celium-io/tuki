import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { useServer } from "@tuki/testing/workspace-rpc";
import { test } from "node:test";
import assert from "node:assert/strict";
import { startPhoneHost } from "@tuki/testing/phone-host";
import type { RpcClient } from "@tuki/testing/workspace-rpc";

useServer();

test("only the requesting phone loads earlier history and stale page requests do nothing", async (t) => {
  const { desktop, phone, stop, dir } = await startPhoneHost();
  t.after(stop);
  const id = crypto.randomUUID();
  await desktop.request({
    type: "importThread",
    data: {
      thread: {
        id,
        workspace: dir,
        provider: "claude",
        title: "Weekly updates",
      },
      entries: Array.from({ length: 10000 }, (_, position) => ({
        threadId: id,
        position,
        type: position % 2 ? "agent" : "user",
        text: "Update " + position,
      })),
      usage: [],
    },
  });
  const duplicate = crypto.randomUUID();
  await desktop.request({
    type: "importThread",
    data: {
      thread: { id: duplicate, workspace: dir, provider: "claude", title: "Weekly updates" },
      entries: [{ threadId: duplicate, position: 0, type: "user", text: "Private preview" }],
      usage: [],
    },
  });
  await t.waitFor(() => assert.ok(phone.views.some((v) => v.threads?.[duplicate])));
  await t.waitFor(() =>
    assert.ok(
      desktop.views.some((v) => v.threads?.[duplicate]?.promptPreview === "Private preview"),
    ),
  );
  assert.ok(
    phone.views.every(
      (v) => !v.threads?.[id]?.promptPreview && !v.threads?.[duplicate]?.promptPreview,
    ),
  );
  for (const viewer of [desktop, phone]) {
    assert.ok(viewer.views.some((v) => v.threads?.[id]?.rowPreview === "Update 9999"));
    assert.ok(viewer.views.every((v) => !v.threads?.[duplicate]?.rowPreview));
  }
  const select = {
    type: "thread",
    threadId: id,
    action: { type: "selectThread" },
  } as const;
  const page = (viewer: RpcClient) =>
    viewer.views.findLast((v) => v.selected === id && v.entries)?.entries;
  function checkPage(start: number, count: number) {
    const entries = page(phone);
    assert.ok(entries);
    assert.equal(entries.start, start);
    assert.equal(entries.changed.length, count);
    const first = entries.changed[0]?.[1];
    const last = entries.changed.at(-1)?.[1];
    assert.equal(first?.type, "user");
    assert.equal(first.text, "Update " + start);
    assert.equal(last?.type, "agent");
    assert.equal(last.text, "Update " + (start + count - 1));
    return entries;
  }
  await Promise.all([desktop.request(select), phone.request(select)]);
  await t.waitFor(() => assert.equal(page(desktop)?.length, 10000));
  await t.waitFor(() => assert.equal(page(phone)?.length, 100));
  await assert.rejects(
    phone.request({
      type: "searchMessages",
      threadId: id,
      root: dir,
      query: "Update",
    }),
  );
  const matches = await desktop.request({
    type: "searchMessages",
    threadId: id,
    root: dir,
    query: "Update",
  });
  assert.equal(matches.length, 40);
  assert.deepEqual(matches[0], {
    threadId: id,
    position: 9999,
    excerpt: "Update 9999",
  });
  const started = performance.now();
  const oldest = await desktop.request({
    type: "searchMessages",
    threadId: id,
    root: dir,
    query: "Update 0",
  });
  t.diagnostic(
    "10,000 entries, oldest message search " + (performance.now() - started).toFixed(1) + " ms",
  );
  assert.deepEqual(oldest, [{ threadId: id, position: 0, excerpt: "Update 0" }]);
  const first = checkPage(9900, 100);
  const bytes = Buffer.byteLength(JSON.stringify(first));
  t.diagnostic("10,000 entries, initial phone transcript " + bytes + " bytes");
  assert.ok(bytes < 20000);
  const command = {
    type: "loadHistory",
    threadId: id,
    before: first.start!,
    all: false,
  } as const;
  await assert.rejects(desktop.request(command), /History changed/);
  await assert.rejects(phone.request({ ...command, threadId: crypto.randomUUID() }), /Select/);
  await phone.request(command);
  await t.waitFor(() => assert.equal(page(phone)?.start, 9800));
  checkPage(9800, 100);
  await assert.rejects(phone.request(command), /History changed/);
  await phone.request({ ...command, before: 9800, all: true });
  await t.waitFor(() => assert.equal(page(phone)?.start, 0));
  checkPage(0, 9800);
  assert.equal(desktop.views.filter((v) => v.selected === id && v.entries).length, 1);
});

test("a phone can search archived side chats on another project without receiving workspace metadata", async (t) => {
  const { desktop, phone, stop, dir } = await startPhoneHost();
  t.after(stop);
  const project = join(dir, "atlas");
  mkdirSync(project);
  const parent = crypto.randomUUID();
  const side = crypto.randomUUID();
  const local = crypto.randomUUID();
  for (const id of [local, parent, side]) {
    await desktop.request({
      type: "importThread",
      data: {
        thread: {
          id,
          workspace: id === local ? dir : project,
          provider: "claude",
          title: "Map",
          ...(id === side
            ? {
                parentId: parent,
                sideChat: true,
                archived: true,
                githubLinks: [
                  {
                    kind: "pull",
                    repo: "example/atlas",
                    id: "78",
                    title: "Private legend",
                    revision: "1",
                    watching: false,
                    status: "open",
                  },
                ],
              }
            : {}),
        },
        entries: Array.from({ length: id === side ? 10000 : 1 }, (_, position) => ({
          threadId: id,
          position,
          type: "user",
          text: position === 5001 ? "North ridge trail" : "Update " + position,
        })),
        usage: [],
      },
    });
  }
  await phone.request({ type: "thread", threadId: local, action: { type: "selectThread" } });
  await t.waitFor(() => assert.equal(phone.views.at(-1)?.selected, local));
  const search = {
    type: "searchThreads",
    threadId: local,
    root: dir,
    scope: "archived",
    query: "North ridge",
  } as const;
  for (const query of ["#78", "Private legend"]) {
    assert.deepEqual((await phone.request({ ...search, query })).hits, []);
  }
  const page = await phone.request({ ...search, query: "Update" });
  assert.equal(page.hits.length, 40);
  assert.ok(page.next);
  const bytes = Buffer.byteLength(JSON.stringify(page));
  t.diagnostic("10,000 entries, phone search page " + bytes + " bytes");
  assert.ok(bytes < 20000);
  assert.deepEqual(await phone.request(search), {
    hits: [
      { threadId: side, source: { kind: "message", position: 5001 }, excerpt: "North ridge trail" },
    ],
  });
  const open = {
    type: "thread",
    threadId: side,
    action: { type: "selectMessage", position: 5001, excerpt: "North ridge trail", archived: true },
  } as const;
  await assert.rejects(
    phone.request({ ...open, action: { ...open.action, excerpt: "Different text" } }),
    /message changed/i,
  );
  await assert.rejects(
    phone.request({ ...open, action: { ...open.action, archived: false } }),
    /message changed/i,
  );
  assert.equal(phone.views.at(-1)?.selected, local);
  const start = phone.views.length;
  await phone.request(open);
  const windows = phone.views
    .slice(start)
    .flatMap((v) => (v.selected === side && v.entries ? [v.entries] : []));
  assert.equal(windows.length, 1);
  const window = windows[0]!;
  assert.equal(window.later, true);
  assert.equal(window.start, 4951);
  assert.equal(window.changed.length, 100);
  const target = window.changed[50]?.[1];
  assert.equal(target?.type, "user");
  assert.equal(target.text, "North ridge trail");
  const size = Buffer.byteLength(JSON.stringify(window));
  t.diagnostic("10,000 entries, phone search window " + size + " bytes");
  assert.ok(size < 20000);
  await phone.request({ type: "loadHistory", threadId: side, before: 4951, all: false });
  const last = () => phone.views.findLast((v) => v.selected === side && v.entries)?.entries;
  await t.waitFor(() => assert.equal(last()?.start, 4851));
  assert.equal(last()?.changed.length, 100);
  await phone.request({ type: "thread", threadId: side, action: { type: "selectThread" } });
  await t.waitFor(() => assert.equal(last()?.start, 9900));
  assert.equal(last()?.later, undefined);
  assert.equal(last()?.length, 100);
  assert.ok(desktop.views.every((v) => v.selected !== side || !v.entries?.later));
  await phone.request({ ...open, action: { ...open.action, position: 3, excerpt: "Update 3" } });
  assert.equal(last()?.start, 0);
  assert.equal(last()?.later, true);
  await phone.request({ type: "loadHistory", threadId: side, before: 0, all: true });
  await t.waitFor(() => assert.equal(last()?.length, 10000));
  assert.equal(last()?.later, undefined);
});
