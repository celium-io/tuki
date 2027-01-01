import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { start, type Harness } from "./prompt-harness.ts";

const image = { name: "trail.png", mimeType: "image/png", data: "AQID" };

async function send(w: Harness, n: number, text: string, files: boolean | "stored" = false) {
  let attachmentIds: string[] = [];
  if (files) {
    await w.request({ type: "setDraft", draft: text });
    await w.wait(() => w.thread()?.draft === text);
    const uploadId = randomUUID();
    const name = "survey.csv";
    if (files === "stored")
      await w.request({ type: "uploadChunk", uploadId, name, size: 3, offset: 0, data: "YWJj" });
    await w.request({
      type: "attachImages",
      images:
        files === "stored"
          ? [{ name, mimeType: "text/csv", data: "", stored: { id: uploadId, size: 3 } }]
          : [image],
      insertion: { draft: text, at: text ? 2 : 0 },
    });
    const chat = await w.wait((c) => c.images.length === 1);
    attachmentIds = chat.images.map((f) => f.id);
  }
  await w.submit(text, { attachmentIds, draftFiles: w.thread()?.draftFiles });
  const chat = await w.wait((c) => c.status === "ready" && c.cursors?.length === n * 2);
  const entry = w.entries().find((e) => e.messageId === "request-" + n);
  assert.ok(entry);
  assert.ok(chat.checkpointRevision);
  return {
    cursorId: "before-" + n,
    messageId: entry.messageId!,
    position: entry.position,
    revision: chat.checkpointRevision,
  };
}

test("editing the third prompt commits the shared draft and files with the rewind, without sending", async (t) => {
  const w = await start(t);
  w.hold("points");
  await send(w, 1, "One");
  await send(w, 2, "Two");
  const third = await send(w, 3, "🌲 map", true);
  await send(w, 4, "Four");
  const fifth = await send(w, 5, "Five");
  const other = await w.otherViewer();
  const action = {
    type: "editFromHere",
    point: { ...third, revision: fifth.revision },
    draftRevision: w.thread()!.draftRevision!,
  } as const;
  await assert.rejects(w.request({ ...action, point: third }), /changed/);
  await assert.rejects(
    w.request({ ...action, point: { ...action.point, cursorId: "before-4" } }),
    /checkpoint/i,
  );
  assert.deepEqual(w.requests(".rewinds"), []);
  const release = w.hold("rewind");
  w.hold("conflicting-anchor");
  let previousReview: string;
  try {
    await other.request(action);
    await w.wait((c) => c.status === "rewinding");
    await assert.rejects(w.request(action), /changed|unavailable/);
    assert.equal(w.users().length, 5);
    assert.equal(w.thread()?.draft, "");
    await w.request({ type: "sendIndependent", expectedProvider: w.provider()!, text: "Later" });
    previousReview = (await w.wait((c) => c.queue.length === 1)).queueRevision!;
  } finally {
    release();
    other.close();
  }
  const done = await w.wait((c) => c.status === "ready" && w.users().length === 2);
  assert.equal(done.paused, true);
  assert.ok(previousReview);
  assert.notEqual(done.queueRevision, previousReview);
  await assert.rejects(w.request({ type: "resumeQueue", revision: previousReview }), /changed/i);
  assert.deepEqual(w.users(), [
    ["request-1", "One"],
    ["request-2", "Two"],
  ]);
  assert.deepEqual(
    w
      .entries()
      .filter((e) => e.type === "agent")
      .map((e) => e.text),
    ["Reply 1", "Reply 2"],
  );
  assert.equal(w.thread()?.draft, "🌲 map");
  const id = done.images[0]!.id;
  assert.deepEqual(done.images, [{ ...image, id }]);
  assert.deepEqual(w.thread()?.draftFiles, [{ id, at: 2 }]);
  const viewer = await w.otherViewer();
  assert.equal(viewer.initial.threads[w.selected()]?.draft, "🌲 map");
  assert.deepEqual(viewer.initial.outbox.images, done.images);
  viewer.close();
  await w.crash();
  await w.open();
  assert.equal(w.users().length, 2);
  assert.equal(w.thread()?.draft, "🌲 map");
  assert.deepEqual(w.thread()?.draftFiles, [{ id, at: 2 }]);
  assert.deepEqual((await w.wait((c) => c.status === "idle")).images, done.images);
  assert.deepEqual(w.requests(".rewinds"), [
    { version: 2, params: { sessionId: "root", cursorId: "before-3" } },
  ]);
  assert.equal(w.requests().length, 5);
});

test("a fork-only checkpoint restores an attachment-only draft independently of its source", async (t) => {
  const w = await start(t);
  w.hold("points");
  w.hold("fork-only");
  const point = await send(w, 1, "", true);
  const parent = w.selected();
  await assert.rejects(
    w.request({
      type: "editFromHere",
      point,
      draftRevision: w.thread()!.draftRevision!,
    }),
    /unavailable/,
  );
  await w.request({ type: "setDraft", draft: "Keep this" });
  await w.wait(() => w.thread()?.draft === "Keep this");
  await w.request({ type: "forkFromHere", point });
  const child = await w.wait((c) => w.selected() !== parent && c.status === "ready");
  assert.deepEqual(child.images, [{ ...image, id: child.images[0]!.id }]);
  assert.equal(w.users().length, 0);
  assert.equal(w.thread()?.forkOrigin?.threadId, parent);
  const fork = w.selected();
  await w.open(parent);
  assert.equal(w.thread()?.draft, "Keep this");
  assert.equal(w.users().length, 1);
  const { review } = await w.command({ type: "threadImpact", threadId: parent, archive: false });
  await w.request({ type: "deleteThread", review });
  await w.open(fork);
  assert.deepEqual((await w.wait((c) => c.status === "idle")).images, child.images);
  assert.equal(w.requests(".forks")[0].cursorId, "before-1");
  assert.equal(w.requests(".forks").length, 1);
  assert.deepEqual(w.requests(".rewinds"), []);
  assert.equal(w.requests().length, 1);
});

test("editing checks stored files before rewind and keeps them through restart", async (t) => {
  const w = await start(t);
  w.hold("points");
  const point = await send(w, 1, "Read this", "stored");
  const parent = w.selected();
  const root = w.attachments;
  const original = join(root, readdirSync(root)[0]!);
  const file = join(original, readdirSync(original)[0]!);
  const edit = { type: "editFromHere", point, draftRevision: w.thread()!.draftRevision! } as const;
  writeFileSync(file, "ab");
  await assert.rejects(w.request(edit), /upload expired or changed/);
  await assert.rejects(w.request({ type: "forkFromHere", point }), /upload expired or changed/);
  assert.deepEqual(w.requests(".rewinds"), []);
  assert.deepEqual(w.requests(".forks"), []);
  writeFileSync(file, "abc");
  await w.request(edit);
  const edited = await w.wait((c) => c.status === "ready" && c.images.length === 1);
  assert.equal(w.thread()?.draft, "Read this");
  assert.equal(file, join(original, edited.images[0]!.stored!.id + ".csv"));
  assert.deepEqual(w.thread()?.draftFiles, [{ id: edited.images[0]!.id, at: 2 }]);
  await w.open(parent);
  assert.deepEqual((await w.wait((c) => c.status === "idle")).images, edited.images);
  assert.equal(readFileSync(file, "utf8"), "abc");
  assert.equal(w.requests().length, 1);
});

test("a fork owns a stored file after its source thread is deleted", async (t) => {
  const w = await start(t);
  w.hold("points");
  const point = await send(w, 1, "Read this", "stored");
  const parent = w.selected();
  const root = w.attachments;
  const original = join(root, readdirSync(root)[0]!);
  const [name] = readdirSync(original);
  w.sql(`CREATE TRIGGER refuse_fork BEFORE INSERT ON threads
    WHEN json_extract(new.data, '$.forkOrigin') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'write rejected'); END;`);
  await assert.rejects(w.request({ type: "forkFromHere", point }));
  assert.equal(w.selected(), parent);
  assert.deepEqual(
    readdirSync(root).flatMap((dir) => readdirSync(join(root, dir))),
    [name],
  );
  w.sql("DROP TRIGGER refuse_fork");
  await w.request({ type: "forkFromHere", point });
  const child = await w.wait((c) => w.selected() !== parent && c.status === "ready");
  const fork = w.selected();
  const copy = child.images[0]!.stored!.id + ".csv";
  assert.notEqual(copy, name);
  assert.equal(w.thread()?.draft, "Read this");
  await w.open(parent);
  const { review } = await w.command({ type: "threadImpact", threadId: parent, archive: false });
  await w.request({ type: "deleteThread", review });
  await w.open(fork);
  assert.deepEqual((await w.wait((c) => c.status === "idle")).images, child.images);
  assert.ok(!existsSync(original));
  assert.equal(readFileSync(join(root, readdirSync(root)[0]!, copy), "utf8"), "abc");
  assert.equal(w.requests().length, 1);
});

test("forking after a reply includes that answer without copying the preceding prompt", async (t) => {
  const w = await start(t);
  w.hold("points");
  const { revision } = await send(w, 1, "Share map", true);
  const parent = w.selected();
  const answer = w.entries().find((e) => e.messageId === "answer-1")!;
  const point = { cursorId: "after-1", messageId: "answer-1", position: answer.position, revision };
  await assert.rejects(
    w.request({ type: "editFromHere", point, draftRevision: w.thread()!.draftRevision! }),
    /user message/,
  );
  await w.request({ type: "forkFromHere", point });
  const child = await w.wait((c) => w.selected() !== parent && c.status === "ready");
  assert.equal(w.thread()?.draft, "");
  assert.deepEqual(child.images, []);
  assert.equal(w.requests(".forks")[0].cursorId, "after-1");
  await w.open(parent);
  assert.deepEqual(w.users(), [["request-1", "Share map"]]);
  assert.equal(w.requests().length, 1);
});

test("a fork uses the reviewed Git commit and starts in its own checkout with no inherited trust", async (t) => {
  const project = mkdtempDisposableSync(join(tmpdir(), "tuki-trail-"));
  t.after(() => project.remove());
  const root = project.path;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git("config", "core.hooksPath", join(root, "disabled"));
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Trail team");
  git("config", "user.email", "team@example.com");
  writeFileSync(join(root, "map"), "base");
  git("add", "map");
  git("commit", "-qm", "trail");
  const w = await start(t, { workspace: root });
  w.hold("points");
  const point = await send(w, 1, "Share map", "stored");
  const files = () =>
    readdirSync(w.attachments).flatMap((dir) => {
      const folder = join(w.attachments, dir);
      return readdirSync(folder).map((name) => join(folder, name));
    });
  const original = files();
  assert.equal(original.length, 1);
  const parent = w.selected();
  const scope = { root, threadId: parent };
  const inspect = { type: "inspect" } as const;
  const actions = { type: "projectActions", ...scope } as const;
  const current = await w.command({ ...actions, operation: inspect });
  const hook = {
    id: "setup",
    label: "Setup",
    hook: "setup" as const,
    command: "echo reviewed > proof",
    preview: null,
  };
  const saved = await w.command({
    ...actions,
    operation: { type: "save", revision: current.revision, action: hook },
  });
  await w.command({
    ...actions,
    operation: { type: "trust", id: hook.id, trusted: true, revision: saved.revision },
  });
  const base = { name: "refs/heads/main", commit: git("rev-parse", "HEAD") };
  const worktree = { root, branch: "trail-fork", base };
  const action = { type: "forkFromHere", point, worktree } as const;
  git("commit", "--allow-empty", "-qm", "new base");
  await assert.rejects(w.request(action), /changed/);
  assert.equal(git("branch", "--list", worktree.branch), "");
  assert.equal(w.requests(".forks").length, 0);
  writeFileSync(join(root, "map"), "local edits");
  base.commit = git("rev-parse", "HEAD");
  const before = git("worktree", "list", "--porcelain");
  w.sql(`CREATE TRIGGER refuse_fork BEFORE INSERT ON threads
    WHEN json_extract(new.data, '$.forkOrigin') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'write rejected'); END;`);
  await assert.rejects(w.request(action));
  assert.equal(w.selected(), parent);
  assert.equal(git("worktree", "list", "--porcelain"), before);
  assert.deepEqual(files(), original);
  assert.equal(git("branch", "--list", worktree.branch), "");
  assert.equal(w.requests(".forks").length, 0);
  w.sql("DROP TRIGGER refuse_fork");
  await w.request(action);
  const child = await w.wait((c) => w.selected() !== parent && c.status === "ready");
  const checkout = w.thread()!.workspace;
  assert.notEqual(checkout, root);
  assert.equal(w.thread()?.draft, "Share map");
  const copies = files().filter((path) => !original.includes(path));
  assert.equal(copies.length, 1);
  assert.ok(copies[0]!.endsWith(child.images[0]!.stored!.id + ".csv"));
  assert.equal(readFileSync(copies[0]!, "utf8"), "abc");
  assert.equal(readFileSync(join(checkout, "map"), "utf8"), "base");
  assert.equal(readFileSync(join(root, "map"), "utf8"), "local edits");
  assert.equal(w.requests(".forks")[0].cwd, checkout);
  const fresh = await w.command({
    ...actions,
    threadId: w.selected(),
    root: checkout,
    operation: inspect,
  });
  assert.deepEqual(fresh.trusted, []);
  assert.deepEqual(fresh.local, [hook]);
  assert.equal(existsSync(join(checkout, "proof")), false);
  assert.equal(w.requests().length, 1);
});

test("typing and queued work during an edit survive the update and its later reply", async (t) => {
  const w = await start(t);
  w.hold("points");
  const point = await send(w, 1, "Share map", true);
  const release = w.hold("rewind");
  const reply = w.hold("receipt");
  const other = await w.otherViewer();
  try {
    await w.request({
      type: "editFromHere",
      point,
      draftRevision: w.thread()!.draftRevision!,
    });
    await w.wait((c) => c.status === "rewinding");
    await other.request({ type: "setDraft", draft: "Keep typing" });
    await w.wait(() => w.thread()?.draft === "Keep typing");
    release();
    const pending = await w.wait((c) => c.queue.length === 1);
    assert.equal(pending.status, "rewinding");
    assert.deepEqual(pending.queue[0]?.images, [image]);
    await assert.rejects(w.resume(), /edit/);
    await other.request({
      type: "sendIndependent",
      expectedProvider: w.provider()!,
      text: "Later",
    });
    await w.wait((c) => c.queue.length === 2);
    reply();
    const done = await w.wait((c) => c.status === "ready");
    assert.equal(done.paused, true);
    assert.deepEqual(
      done.queue.map((item) => item.text),
      ["Share map", "Later"],
    );
    assert.equal(w.thread()?.draft, "Keep typing");
    await w.open();
    assert.deepEqual((await w.wait((c) => c.paused)).queue, done.queue);
    assert.match(w.entries().at(-1)?.text ?? "", /first in the paused queue/);
    assert.equal(w.thread()?.draft, "Keep typing");
    assert.equal(w.requests().length, 1);
  } finally {
    other.close();
  }
});

for (const fault of ["abort", "ignore files", "ignore thread"]) {
  test("a rejected draft save leaves the original history intact, " + fault, async (t) => {
    const w = await start(t);
    w.hold("points");
    const point = await send(w, 1, "Share map", true);
    const action = {
      type: "editFromHere",
      point,
      draftRevision: w.thread()!.draftRevision!,
    } as const;
    await w.request({ type: "setDraft", draft: "Draft elsewhere" });
    await w.wait(() => w.thread()?.draft === "Draft elsewhere");
    await assert.rejects(w.request(action), /draft/i);
    await w.request({ type: "setDraft", draft: "" });
    await w.wait(() => w.thread()?.draft === "");
    await assert.rejects(w.request(action), /draft/i);
    assert.deepEqual(w.requests(".rewinds"), []);
    w.sql(
      fault === "ignore thread"
        ? `CREATE TRIGGER refuse_draft BEFORE INSERT ON threads
       WHEN json_extract(new.data, '$.draft') = 'Share map' BEGIN SELECT RAISE(IGNORE); END;`
        : `CREATE TRIGGER refuse_files BEFORE INSERT ON outbox
       WHEN json_array_length(new.data, '$.images') > 0 BEGIN SELECT RAISE(${fault === "abort" ? "ABORT, 'write rejected'" : "IGNORE"}); END;`,
    );
    await w.request({ ...action, draftRevision: w.thread()!.draftRevision! });
    const failed = await w.wait((c) => c.status === "idle");
    assert.equal(w.users().length, 1);
    assert.equal(w.thread()?.draft, "");
    assert.deepEqual(failed.images, []);
    assert.match(w.entries().at(-1)?.text ?? "", /could not save/);
    await w.open();
    assert.equal(w.users().length, 1);
    assert.equal(w.thread()?.draft, "");
    assert.equal(w.requests().length, 1);
  });
}
