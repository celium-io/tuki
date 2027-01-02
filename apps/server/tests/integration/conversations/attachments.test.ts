import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  connect,
  latestChat,
  primary,
  profileDir,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

test("only a complete upload from this viewer can attach, with bounded snapshots and thread cleanup", async (t) => {
  const id = primary.views[0].selected;
  const { act, actRaw } = thread(primary, id);
  const other = thread(await connect(id), id);
  const uploadId = randomUUID();
  const name = "rainfall.xlsx";
  const chunk = Buffer.alloc(1024 * 1024, 42);
  const size = chunk.length * 2;
  const part = {
    type: "uploadChunk",
    uploadId,
    size,
    name,
    offset: 0,
    data: chunk.toString("base64"),
  } as const;
  const image = {
    stored: { id: uploadId, size },
    name,
    mimeType: "application/octet-stream",
    data: "",
  };
  const attach = { type: "attachImages", images: [image] } as const;
  assert.equal(primary.views[0].attachmentLimitMib, 2048);
  const limit = 2 ** 31;
  await assert.rejects(actRaw({ ...part, size: limit + 1 }), /2048 MiB/);
  await act({ ...part, size: limit });
  await assert.rejects(actRaw({ ...part, size: limit, offset: limit - 1 }), /expired or changed/);
  await act({ type: "cancelUpload", uploadId });
  await assert.rejects(actRaw({ ...part, name: "../rain.xlsx" }), /Invalid attachment name/);
  await assert.rejects(actRaw({ ...part, offset: -1 }), /Invalid workspace command/);
  await act(part);
  await assert.rejects(act({ ...part, offset: 1 }), /expired or changed/);
  await assert.rejects(other.actRaw(attach), /expired or changed/);
  await act({ ...part, offset: chunk.length });
  await actRaw(attach);
  await assert.rejects(actRaw(attach), /expired or changed/);
  const view = (await connect(id)).views[0];
  const files = view.outbox.images;
  assert.equal(files.length, 1);
  assert.equal(files[0]!.name, name);
  assert.equal(files[0]!.data, "");
  assert.ok(Buffer.byteLength(JSON.stringify(view.outbox)) < 2048);
  assert.ok(!JSON.stringify(view.outbox).includes(profileDir()));
  await act({
    type: "submit",
    text: "Inspect uploaded file",
    attachmentIds: [files[0]!.id],
  });
  await t.waitFor(
    () => {
      assert.equal(latestChat(primary, id)?.status, "ready");
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text.includes("Opened .xlsx 2097152 42 42"),
          ),
        ),
      );
    },
    { timeout: 30000 },
  );
  const root = join(profileDir(), "attachments");
  const target = join(root, readdirSync(root)[0]!);
  const [stored] = readdirSync(target);
  assert.deepEqual(readFileSync(join(target, stored!)), Buffer.concat([chunk, chunk]));
  await act({ type: "deleteThread" });
  assert.ok(!existsSync(target));
});

test("a shared copy survives restart, changes independently and is discarded on removal", async () => {
  const { root } = await primary.request({ type: "projects" });
  const create = () =>
    primary.request({
      type: "newThread",
      root,
      provider: "claude",
      draft: "Inspect the survey",
      parentId: null,
    });
  const targetId = await create();
  const id = await create();
  const { act } = thread(primary, id);
  const uploadId = randomUUID(),
    name = "survey.csv",
    size = 3;
  await act({
    type: "uploadChunk",
    uploadId,
    name,
    size,
    offset: 0,
    data: "YWJj",
  });
  await act({
    type: "attachImages",
    images: [{ name, data: "", mimeType: "text/csv", stored: { id: uploadId, size } }],
  });
  const get = async (id: string) => (await connect(id)).views[0].outbox.images[0]!;
  const src = await get(id);
  await act({
    type: "sendAttachments",
    targetId,
    targetProvider: "claude",
    text: null,
    attachmentIds: [src.id],
  });
  const dest = await get(targetId);
  assert.notEqual(src.stored?.id, dest.stored?.id);
  const base = join(profileDir(), "attachments");
  const path = (key: string) =>
    join(
      base,
      readdirSync(base).find((dir) => existsSync(join(base, dir, key + ".csv")))!,
      key + ".csv",
    );
  const original = path(src.stored!.id);
  const copy = path(dest.stored!.id);
  assert.equal(readFileSync(copy, "utf8"), "abc");
  writeFileSync(copy, "edited copy");
  assert.equal(readFileSync(original, "utf8"), "abc");
  const unfinished = join(copy, "..", ".upload-" + randomUUID());
  writeFileSync(unfinished, "partial");
  await restartAfter(0);
  assert.ok(!existsSync(unfinished));
  await thread(await connect(id), id).act({ type: "deleteThread" });
  assert.equal(readFileSync(copy, "utf8"), "edited copy");
  await thread(await connect(targetId), targetId).act({
    type: "removeImage",
    id: dest.id,
  });
  assert.ok(!existsSync(copy));
});

async function uploadedDraft() {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "Read the survey",
    parentId: null,
  });
  const { act } = thread(primary, id);
  const uploadId = randomUUID();
  const name = "survey.csv";
  await act({ type: "uploadChunk", uploadId, name, size: 3, offset: 0, data: "YWJj" });
  await act({
    type: "attachImages",
    images: [{ name, data: "", mimeType: "text/csv", stored: { id: uploadId, size: 3 } }],
  });
  const read = async () => (await connect(id)).views[0];
  const original = (await read()).outbox.images;
  const base = join(profileDir(), "attachments");
  const filename = original[0]!.stored!.id + ".csv";
  const path = readdirSync(base)
    .map((dir) => join(base, dir, filename))
    .find((file) => existsSync(file))!;
  assert.equal(readFileSync(path, "utf8"), "abc");
  const discard = async (undoId: string) => {
    const row = (await read()).threads[id]!;
    await act({
      type: "discardDraft",
      undoId,
      draftRevision: row.draftRevision!,
      reviewed: {
        draft: "Read the survey",
        provider: row.provider,
        files: [],
        attachmentIds: [original[0]!.id],
      },
    });
    const view = await read();
    assert.deepEqual(view.outbox.images, []);
    assert.ok(!JSON.stringify(view.outbox).includes(original[0]!.stored!.id));
  };
  return { act, discard, original, path, read };
}

test("Undo retains a discarded upload only while the viewer can restore it", async (t) => {
  const { act, discard, original, path, read } = await uploadedDraft();
  await discard("restore");
  await act({ type: "undoThreadAction", undoId: "restore" });
  assert.deepEqual((await read()).outbox.images, original);
  assert.equal(readFileSync(path, "utf8"), "abc");
  await discard("dismiss");
  await act({ type: "forgetThreadAction", undoId: "dismiss" });
  await t.waitFor(() => assert.ok(!existsSync(path)), { timeout: 10000 });
});

test("restart finishes an interrupted discard and preserves an upload restored by Undo", async () => {
  const restored = await uploadedDraft();
  await restored.discard("restore");
  await restored.act({ type: "undoThreadAction", undoId: "restore" });
  const discarded = await uploadedDraft();
  await discarded.discard("interrupted");
  const neighbor = join(discarded.path, "..", randomUUID() + ".csv");
  await restartAfter(0, {}, () => {
    // Reproduce an exit after the SQLite commit but before the viewer's cleanup.
    writeFileSync(discarded.path, "abc");
    writeFileSync(neighbor, "unrelated upload");
  });
  assert.ok(!existsSync(discarded.path));
  assert.deepEqual((await discarded.read()).outbox.images, []);
  assert.equal(readFileSync(neighbor, "utf8"), "unrelated upload");
  assert.equal(readFileSync(restored.path, "utf8"), "abc");
  assert.deepEqual((await restored.read()).outbox.images, restored.original);
});

test("denial arrives before one follow-up and a stale viewer cannot repeat it", async (t) => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  const { act } = thread(primary, id);
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(latestChat(primary, id)?.permissions[0]), {
    timeout: 30000,
  });
  const requestId = latestChat(primary, id)!.permissions[0]!.requestId;
  const other = thread(await connect(id), id);
  assert.equal(other.client.views[0].chat.permissions[0]?.requestId, requestId);
  const denial = {
    type: "denyWithNote",
    requestId,
    note: "Please use the sample instead.",
  } as const;
  await assert.rejects(act({ ...denial, note: " " }), /Enter a note/);
  await act(denial);
  await assert.rejects(other.act(denial), /already resolved/);
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: " + denial.note,
          ),
        ),
      ),
    { timeout: 30000 },
  );
  const snapshot = (await connect(id)).views[0];
  assert.deepEqual(
    snapshot.entries.changed.flatMap(([, e]) => (e.type === "agent" ? [e.text] : [])),
    ["Permission: deny", "Received: " + denial.note],
  );
});

async function newUploadThread() {
  const { root } = await primary.request({ type: "projects" });
  return primary.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "Inspect the survey",
    parentId: null,
  });
}

test("an upload receipt survives restart and a later upload fences a stale retry", async () => {
  const id = await newUploadThread();
  const second = thread(await connect(id), id);
  const upload = { id: randomUUID(), revision: 1 };
  const attach = {
    type: "attachImages",
    upload,
    images: [{ name: "rain.txt", mimeType: "text/plain", data: "YWJj" }],
  };
  await assert.rejects(
    thread(primary, id).actRaw({ ...attach, insertion: { draft: "changed", at: 0 } }),
    /draft changed/,
  );
  await thread(primary, id).actRaw(attach);
  const read = async () => (await connect(id)).views[0];
  assert.deepEqual((await read()).threads[id]!.lastUpload, upload);
  await assert.rejects(second.actRaw(attach), /Check the draft/);
  const later = { id: randomUUID(), revision: 2 };
  await second.actRaw({ ...attach, upload: later });
  await restartAfter(0);
  const viewer = thread(await connect(id), id);
  await assert.rejects(viewer.actRaw(attach), /Check the draft/);
  const view = await read();
  assert.deepEqual(view.threads[id]!.lastUpload, later);
  assert.equal(view.outbox.images.length, 2);
});

test("interrupted uploads release reservations without cancelling another viewer's file", async (t) => {
  const id = await newUploadThread();
  const other = thread(await connect(id), id);
  const first = thread(primary, id);
  const uploadId = randomUUID();
  const part = {
    type: "uploadChunk",
    uploadId,
    name: "rain.csv",
    size: 4,
    offset: 0,
    data: "YQ==",
  } as const;
  const root = join(profileDir(), "attachments");
  const pending = () =>
    readdirSync(root, { recursive: true }).filter((path) => String(path).includes(".upload-"));
  await first.act(part);
  await other.act(part);
  assert.equal(pending().length, 2);
  await first.act({ type: "cancelUpload", uploadId });
  assert.equal(pending().length, 1);
  await assert.rejects(first.act({ ...part, offset: 1 }), /expired/);
  await other.act({ ...part, offset: 1 });
  await other.client.close();
  await t.waitFor(() => assert.equal(pending().length, 0));
  for (let i = 0; i < 8; i++) await first.act({ ...part, uploadId: randomUUID() });
  assert.equal(pending().length, 8);
  await thread(await connect(id), id).act({ type: "deleteThread" });
  await t.waitFor(() => assert.equal(pending().length, 0));
  await assert.rejects(first.act({ ...part, offset: 1 }));
  const neighbor = await newUploadThread();
  const next = thread(primary, neighbor);
  await next.act(part);
  assert.equal(pending().length, 1);
  await next.act({ type: "cancelUpload", uploadId });
});
