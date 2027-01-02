import { mkdirSync } from "node:fs";
import { lstat, mkdir, realpath, rmdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { app, dialog } from "electron";
import type { HostWarning } from "@tuki/client/shared/view";
import { executable } from "./registry";
import {
  existingServer,
  launchServer,
  packagedRuntime,
  sourceRuntime,
  ProfileError,
} from "./launcher";
import { PROFILE_VENDOR, PROFILE_NAME } from "@tuki/protocol/constants";

export const runtime = app.isPackaged
  ? packagedRuntime(process.resourcesPath)
  : sourceRuntime(resolve(app.getAppPath(), "../.."));

// A product name change must not strand the original Electron profile, including IndexedDB.
export function configureProfile() {
  const override = app.commandLine.getSwitchValue("user-data-dir") || process.env.TUKI_DATA_DIR;
  if (!app.isPackaged && !override) return app.getPath("userData");
  const userData = resolve(override || join(app.getPath("appData"), PROFILE_VENDOR, PROFILE_NAME));
  try {
    mkdirSync(userData, { recursive: true });
  } catch {
    throw new ProfileError(
      userData,
      "Tuki cannot open this folder. Check the path and folder permissions, then try again.",
    );
  }
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);
  return userData;
}

// Windows can report success to two concurrent removals of the same directory.
// Only the launch that creates the sibling directory may consume the empty marker.
export async function takeContextReview() {
  if (!app.isPackaged) return;
  const pending = join(process.resourcesPath, "review-contexts.pending");
  const claim = join(process.resourcesPath, "review-contexts.claim");
  try {
    if (!(await lstat(pending)).isDirectory()) return;
    await mkdir(claim);
  } catch {
    return;
  }
  try {
    await rmdir(pending);
    return "review-contexts";
  } catch {
    return;
  } finally {
    await rmdir(claim).catch(() => {});
  }
}

function rendererUrl() {
  const value = process.env.ELECTRON_RENDERER_URL;
  if (app.isPackaged || !import.meta.env.DEV || !value) return;
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("The development renderer must run on loopback.");
  }
  return url.href;
}
export const devUrl = rendererUrl();

export async function startServer(
  dataDir: string,
  reason: "launch" | "restart" = "launch",
  onWarning?: (warning?: HostWarning) => void,
  onProgress?: (completed: number, total: number) => void,
) {
  const version = app.isPackaged ? app.getVersion() : undefined;
  const existing = await existingServer(dataDir, version);
  if (existing)
    return {
      ...existing,
      stop: undefined,
      warning: () => undefined,
      exited: new Promise<void>((done) => {
        const check = setInterval(() => {
          try {
            process.kill(existing.pid, 0);
          } catch {
            clearInterval(check);
            done();
          }
        }, 1000);
        check.unref();
      }),
      native: false,
      // A standalone server can restart on a new port while the window stays open.
      endpoint: async () => {
        const live = await existingServer(dataDir, version);
        if (!live) throw new Error("The attached server stopped.");
        return live.endpoint();
      },
    };
  // A console Node executable lets Codex inherit the SDK's hidden Windows console.
  const config =
    !runtime.packaged && process.platform === "win32"
      ? { ...runtime, node: await executable("node").catch(() => process.execPath) }
      : runtime;
  const native = process.env.TUKI_BROWSER_HOST !== "headless";
  const launch = (workspace?: string) =>
    launchServer(
      config,
      dataDir,
      devUrl && new URL(devUrl).origin,
      native ? "desktop" : "headless",
      {
        workspace,
        onWarning,
        onProgress,
        userDataDir: app.commandLine.getSwitchValue("user-data-dir"),
      },
    );
  // After a crash the window reconnects with its current selection. Reapplying
  // the initial override would redirect it back to the launch folder.
  const explicit =
    runtime.packaged && reason === "restart" ? undefined : process.env.TUKI_WORKSPACE;
  let server = await launch(explicit);
  if (!server) {
    // Quit waits for an in-flight restart. Never block it on a native dialog.
    if (reason === "restart")
      throw new Error("No saved project folder is available. Reopen Tuki and choose a project.");
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "Choose a project folder you trust",
      buttonLabel: "Open project",
      properties: ["openDirectory"],
    });
    if (canceled || !filePaths[0]) return;
    server = await launch(await realpath(filePaths[0]));
    if (!server)
      throw new Error(
        "The selected folder is unavailable. Reopen Tuki and choose a folder outside Tuki's managed files.",
      );
  }
  return { ...server, native };
}
