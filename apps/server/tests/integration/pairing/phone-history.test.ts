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
