import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { browserDownloads } from "./browser-downloads.ts";

function download(path: string) {
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => "trail.png",
    getURLChain: () => ["https://example.org/trail.png?token=hidden"],
    getSavePath: () => path,
    getTotalBytes: () => 500 * 1024 * 1024,
    getReceivedBytes: () => 1024,
    setSaveDialogOptions: (options: Electron.SaveDialogOptions) => {
      assert.deepEqual(options, { title: "Save download", defaultPath: "trail.png" });
    },
    cancel: () => item.emit("done", {}, "cancelled"),
  });
  return item as unknown as Electron.DownloadItem;
}

test("show only completed downloads by ID, with private paths and internet origin", async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-transfer-"));
  const path = join(dir.path, "photo.png");
  writeFileSync(path, "picture");
  const revealed: string[] = [];
  const history = browserDownloads(
    (rows) => {
      assert.ok(!JSON.stringify(rows).includes("hidden"));
      assert.ok(!JSON.stringify(rows).includes("tuki-transfer-"));
    },
    (path) => revealed.push(path),
  );
  const item = download(path);
  assert.ok(history.accept(item));
  const id = history.list()[0]!.id;
  assert.throws(() => history.action(id, "reveal"));
  item.emit("updated", {}, "progressing");
  assert.equal(history.list()[0]!.received, 1024);
  item.emit("done", {}, "completed");
  await t.waitFor(() => assert.equal(history.list()[0]!.status, "saved"));
  if (process.platform === "win32")
    assert.match(readFileSync(path + ":Zone.Identifier", "utf8"), /ZoneId=3/);
  history.action(id, "reveal");
  assert.deepEqual(revealed, [path]);
  assert.throws(() => history.action(path, "reveal"));
  assert.throws(() => history.action(id, "cancel"));
  history.dispose();
});

test("refuse unsafe redirects, cancellations and unavailable internet marking", async (t) => {
  const history = browserDownloads(
    () => {},
    () => assert.fail(),
    async () => {
      throw new Error("hidden");
    },
  );
  const unsafe = download("x");
  unsafe.getURLChain = () => ["https://example.org/", "file:///blocked"];
  assert.equal(history.accept(unsafe), false);
  const cancelled = download("x");
  assert.ok(history.accept(cancelled));
  const id = history.list()[0]!.id;
  history.action(id, "cancel");
  assert.equal(history.list()[0]!.status, "cancelled");
  assert.throws(() => history.action(id, "reveal"));
  const failed = download("x");
  assert.ok(history.accept(failed));
  failed.emit("done", {}, "completed");
  await t.waitFor(() => assert.equal(history.list()[0]!.status, "unmarked"));
  assert.throws(() => history.action(history.list()[0]!.id, "reveal"));
  history.dispose();
});

test(
  "a local zone stream cannot stand in for an internet mark",
  { skip: process.platform !== "win32" },
  async (t) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-transfer-"));
    const path = join(dir.path, "photo.png");
    writeFileSync(path, "picture");
    writeFileSync(path + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=1\r\n");
    const history = browserDownloads(
      () => {},
      () => assert.fail(),
    );
    const item = download(path);
    assert.ok(history.accept(item));
    item.emit("done", {}, "completed");
    await t.waitFor(() => assert.equal(history.list()[0]!.status, "unmarked"));
    history.dispose();
  },
);
