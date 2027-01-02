import { test, type TestContext } from "node:test";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { DesktopUpdate } from "@tuki/client/shared/platform";
import type { BrowserWindow } from "electron";
import type { AppUpdater } from "electron-updater";

let root: string;
const current = "0.1.0-nightly.20261210.9";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
export const updateKey = publicKey.export({ type: "spki", format: "der" }).toString("base64");
export const app = {
  isPackaged: true,
  getVersion: () => current,
  getPath: () => root,
  whenReady: async () => {},
  commandLine: { getSwitchValue: () => "" },
  quit: () => {},
  releaseSingleInstanceLock: () => {},
};
export const dialog = { showMessageBoxSync: () => 0, showErrorBox: () => {} };
export const shell = { openExternal: async () => {} };
export const spawn = test.mock.fn(() => {
  const child = Object.assign(new EventEmitter(), { unref: test.mock.fn() });
  queueMicrotask(() => child.emit("spawn"));
  return child;
});

async function setup(t: TestContext, platform: "linux" | "win32") {
  spawn.mock.resetCalls();
  const dir = mkdtempDisposableSync(join(tmpdir(), "update-"));
  t.after(() => dir.remove());
  root = dir.path;
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (
        spec === "electron" ||
        spec === "./update-key.ts" ||
        (spec === "node:child_process" && context.parentURL?.endsWith("/updates.ts"))
      )
        return { url: import.meta.url, shortCircuit: true };
      return next(spec, context);
    },
  });
  t.after(() => hooks.deregister());
  const { desktopUpdates } = await import("./updates.ts");
  const { NsisUpdater, AppImageUpdater } = await import("electron-updater");
  t.mock.property(process, "versions", { ...process.versions, chrome: "156.0.8078.159" });
  const original = { platform: process.platform, arch: process.arch };
  const env = process.env;
  t.after(() => {
    process.env = env;
    for (const [key, value] of Object.entries(original))
      Object.defineProperty(process, key, { value });
  });
  const image = join(root, "Tuki preview.AppImage");
  process.env = platform === "linux" ? { APPIMAGE: image } : {};
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "arch", { value: "x64" });
  const path = join(root, "installer");
  const release = { version: current + ".2" };
  const sha512 = createHash("sha512").update("example").digest("base64");
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    const { version } = release;
    if (url === "https://api.github.com/repos/celium-io/tuki/releases?per_page=30")
      return Response.json([
        { tag_name: "v" + version, immutable: true, draft: false, prerelease: true },
      ]);
    assert.equal(
      url,
      "https://github.com/celium-io/tuki/releases/download/v" + version + "/nightly.json",
    );
    const name =
      platform === "linux"
        ? "Tuki-" + version + "-linux-x86_64.AppImage"
        : "Tuki-Setup-" + version + "-x64.exe";
    const payload = JSON.stringify({
      version,
      downloads: [{ url: name, size: 7, sha512 }],
    });
    return Response.json({
      payload,
      signature: sign(null, Buffer.from(payload), privateKey).toString("base64"),
    });
  });
  const install = t.mock.method(NsisUpdater.prototype, "quitAndInstall", () => {});
  const download = t.mock.method(
    platform === "linux" ? AppImageUpdater.prototype : NsisUpdater.prototype,
    "downloadUpdate",
    async function (this: AppUpdater) {
      assert.equal(this.autoInstallOnAppQuit, false);
      assert.equal(this.autoDownload, false);
      writeFileSync(path, "example");
      return [path];
    },
  );
  const viewer: { state?: DesktopUpdate; owns: boolean } = { owns: true };
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (_: string, s: DesktopUpdate) => {
        viewer.state = { ...s };
      },
    },
  } as unknown as BrowserWindow;
  const updates = desktopUpdates(
    root,
    () => win,
    () => viewer.owns,
  )!;
  await t.waitFor(() =>
    assert.ok(viewer.state?.status === "ready" || viewer.state?.status === "failed"),
  );
  assert.equal(viewer.state?.status, "ready");
  assert.equal(viewer.state?.chromium, "156.0.8078.159");
  return { updates, viewer, release, fetch, download, install, image, path };
}

test("only an explicit confirmed restart installs the verified version", async (t) => {
  const { updates, viewer, release, fetch, download, install, path } = await setup(t, "win32");
  const previous = release.version;
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(download.mock.callCount(), 1);
  await updates.run("restart", previous);
  assert.equal(install.mock.callCount(), 0);
  await updates.run("dismiss", previous);
  assert.ok(viewer.state?.dismissed);
  const version = current + ".3";
  release.version = version;
  await updates.run("disable");
  await updates.run("check");
  assert.equal(viewer.state?.version, version);
  assert.equal(viewer.state?.dismissed, false);
  assert.equal(download.mock.callCount(), 1);
  await updates.run("download", version);
  assert.equal(download.mock.callCount(), 2);
  t.mock.method(dialog, "showMessageBoxSync", () => 1);
  await updates.run("restart", previous);
  assert.equal(install.mock.callCount(), 0);
  writeFileSync(path, "changed");
  await updates.run("restart", version);
  assert.equal(viewer.state?.status, "failed");
  assert.equal(install.mock.callCount(), 0);
  await updates.run("check");
  await updates.run("enable");
  viewer.owns = false;
  await updates.run("restart", version);
  assert.equal(viewer.state?.status, "manual");
  assert.equal(install.mock.callCount(), 0);
  viewer.owns = true;
  await updates.run("check");
  await updates.run("restart", version);
  assert.equal(install.mock.callCount(), 1);
  assert.deepEqual(install.mock.calls[0]?.arguments, [true, true]);
});

test("a confirmed AppImage restart releases the lock and launches the installed file once", async (t) => {
  const { updates, image, release } = await setup(t, "linux");
  const quit = t.mock.method(app, "quit");
  const unlock = t.mock.method(app, "releaseSingleInstanceLock", () => spawn.mock.callCount());
  const error = t.mock.method(dialog, "showErrorBox");
  writeFileSync(image, "old");
  await updates.run("restart", release.version);
  await updates.restartAppImage();
  assert.equal(readFileSync(image, "utf8"), "old");
  assert.equal(quit.mock.callCount(), 0);
  t.mock.method(dialog, "showMessageBoxSync", () => 1);
  await updates.run("restart", release.version);
  assert.equal(readFileSync(image, "utf8"), "example");
  assert.equal(quit.mock.callCount(), 1);
  assert.equal(unlock.mock.callCount(), 0);
  assert.equal(spawn.mock.callCount(), 0);
  await updates.restartAppImage();
  await updates.restartAppImage();
  assert.equal(error.mock.callCount(), 0);
  assert.equal(unlock.mock.callCount(), 1);
  assert.equal(unlock.mock.calls[0]?.result, 0, "release the lock before spawning");
  assert.equal(spawn.mock.callCount(), 1);
  assert.deepEqual(spawn.mock.calls[0]?.arguments, [
    image,
    [],
    { detached: true, stdio: "ignore" },
  ]);
  assert.equal(spawn.mock.calls[0]?.result?.unref.mock.callCount(), 1);
});

test("a changed AppImage during shutdown cannot run", async (t) => {
  const { updates, image, release } = await setup(t, "linux");
  const error = t.mock.method(dialog, "showErrorBox");
  t.mock.method(dialog, "showMessageBoxSync", () => 1);
  await updates.run("restart", release.version);
  writeFileSync(image, "changed");
  await updates.restartAppImage();
  assert.equal(spawn.mock.callCount(), 0);
  assert.equal(error.mock.callCount(), 1);
});

test("an AppImage launch error warns the user without a second launch", async (t) => {
  const { updates, release } = await setup(t, "linux");
  const error = t.mock.method(dialog, "showErrorBox");
  t.mock.method(dialog, "showMessageBoxSync", () => 1);
  spawn.mock.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { unref: t.mock.fn() });
    queueMicrotask(() => child.emit("error", new Error("Permission denied")));
    return child;
  });
  await updates.run("restart", release.version);
  await updates.restartAppImage();
  await updates.restartAppImage();
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal(error.mock.callCount(), 1);
  assert.equal(spawn.mock.calls[0]?.result?.unref.mock.callCount(), 0);
});
