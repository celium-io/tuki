import { test } from "node:test";
import { registerHooks } from "node:module";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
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
};
export const dialog = { showMessageBoxSync: () => 0 };
export const shell = { openExternal: async () => {} };

test("only an explicit confirmed restart installs the verified version", async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "update-"));
  root = dir.path;
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec === "electron" || spec === "./update-key.ts")
        return { url: import.meta.url, shortCircuit: true };
      return next(spec, context);
    },
  });
  t.after(() => hooks.deregister());
  const { desktopUpdates } = await import("./updates.ts");
  const { NsisUpdater } = await import("electron-updater");
  const original = { platform: process.platform, arch: process.arch };
  const env = process.env;
  t.after(() => {
    process.env = env;
    for (const [key, value] of Object.entries(original))
      Object.defineProperty(process, key, { value });
  });
  process.env = {};
  Object.defineProperty(process, "platform", { value: "win32" });
  Object.defineProperty(process, "arch", { value: "x64" });
  const path = join(root, "installer");
  let version = current + ".2";
  const sha512 = createHash("sha512").update("example").digest("base64");
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.startsWith("https://api.github.com/"))
      return Response.json([
        { tag_name: "v" + version, immutable: true, draft: false, prerelease: true },
      ]);
    assert.equal(
      url,
      "https://github.com/yuvalb/tuki/releases/download/v" + version + "/nightly.json",
    );
    const payload = JSON.stringify({
      version,
      downloads: [{ url: "Tuki-Setup-" + version + "-x64.exe", size: 7, sha512 }],
    });
    return Response.json({
      payload,
      signature: sign(null, Buffer.from(payload), privateKey).toString("base64"),
    });
  });
  const install = t.mock.method(NsisUpdater.prototype, "quitAndInstall", () => {});
  const download = t.mock.method(
    NsisUpdater.prototype,
    "downloadUpdate",
    async function (this: AppUpdater) {
      assert.equal(this.autoInstallOnAppQuit, false);
      assert.equal(this.autoDownload, false);
      writeFileSync(path, "example");
      return [path];
    },
  );
  let state: DesktopUpdate | undefined;
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (_: string, s: DesktopUpdate) => {
        state = { ...s };
      },
    },
  } as unknown as BrowserWindow;
  let owns = true;
  const updates = desktopUpdates(
    root,
    () => win,
    () => owns,
  )!;
  await t.waitFor(() => assert.ok(state?.status === "ready" || state?.status === "failed"));
  assert.equal(state?.status, "ready");
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(download.mock.callCount(), 1);
  await updates.run("restart", version);
  assert.equal(install.mock.callCount(), 0);
  await updates.run("dismiss", version);
  assert.ok(state?.dismissed);
  const previous = version;
  version = current + ".3";
  await updates.run("disable");
  await updates.run("check");
  assert.equal(state?.version, version);
  assert.equal(state?.dismissed, false);
  assert.equal(download.mock.callCount(), 1);
  await updates.run("download", version);
  assert.equal(download.mock.callCount(), 2);
  t.mock.method(dialog, "showMessageBoxSync", () => 1);
  await updates.run("restart", previous);
  assert.equal(install.mock.callCount(), 0);
  writeFileSync(path, "changed");
  await updates.run("restart", version);
  assert.equal(state?.status, "failed");
  assert.equal(install.mock.callCount(), 0);
  await updates.run("check");
  await updates.run("enable");
  owns = false;
  await updates.run("restart", version);
  assert.equal(state?.status, "manual");
  assert.equal(install.mock.callCount(), 0);
  owns = true;
  await updates.run("check");
  await updates.run("restart", version);
  assert.equal(install.mock.callCount(), 1);
  assert.deepEqual(install.mock.calls[0]?.arguments, [true, true]);
});
