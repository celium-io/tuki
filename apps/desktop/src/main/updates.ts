import { app, dialog, shell, type BrowserWindow } from "electron";
import { AppImageUpdater, NsisUpdater, Provider, type UpdateInfo } from "electron-updater";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import type { DesktopUpdate, UpdateAction } from "@tuki/client/shared/platform";
import { gt } from "semver";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  authenticatedFile,
  checkBytes,
  newest,
  nightly,
  replaceImage,
  releases,
} from "./nightly.ts";

async function json(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error("Cannot retrieve update");
  return response.json();
}

type FileInfo = ReturnType<typeof authenticatedFile>;

function downloader(version: string, file: FileInfo, progress: (percent: number) => void) {
  // Pass only the authenticated file to electron-updater. Never re-fetch unsigned metadata.
  class SignedRelease extends Provider<UpdateInfo> {
    constructor(_config: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super({ ...runtime, isUseMultipleRangeRequest: false });
    }
    async getLatestVersion() {
      return {
        version,
        files: [file],
        path: file.url,
        sha512: file.sha512,
        releaseDate: new Date().toISOString(),
      };
    }
    resolveFiles() {
      return [{ url: new URL(releases + "/download/v" + version + "/" + file.url), info: file }];
    }
  }
  const Installer = process.platform === "win32" ? NsisUpdater : AppImageUpdater;
  const updater = new Installer({ provider: "custom", updateProvider: SignedRelease });
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  updater.on("download-progress", ({ percent }) => progress(Math.floor(percent)));
  return updater;
}

export function desktopUpdates(
  dir: string,
  window: () => BrowserWindow | undefined,
  ownsServer: () => boolean,
) {
  const current = app.getVersion();
  if (!app.isPackaged || !nightly(current) || process.env.TUKI_BACKGROUND_WINDOW === "1") return;
  const image = process.platform === "linux" && process.env.APPIMAGE;
  const supported =
    ownsServer() &&
    !app.commandLine.getSwitchValue("user-data-dir") &&
    !process.env.TUKI_DATA_DIR &&
    process.arch === "x64" &&
    (process.platform === "win32" || !!(image && isAbsolute(image)));
  const disabled = join(dir, "disable-update-download");
  let state: DesktopUpdate = {
    current,
    chromium: process.versions.chrome,
    status: "checking",
    automatic: supported && !existsSync(disabled),
    supported,
  };
  let dismissed: string | undefined;
  let prepared:
    { path: string; file: FileInfo; updater: ReturnType<typeof downloader> } | undefined;
  let busy = false;
  let restartDigest: string | undefined;

  async function restartAppImage() {
    if (!image || !restartDigest) return;
    const digest = restartDigest;
    restartDigest = undefined;
    try {
      await checkBytes(image, digest);
      // Electron's Linux relauncher sets NoNewPrivs, preventing FUSE from mounting the image.
      app.releaseSingleInstanceLock();
      const child = spawn(image, [], { detached: true, stdio: "ignore" });
      await once(child, "spawn");
      child.unref();
    } catch {
      dialog.showErrorBox("Tuki could not restart", "Verify the AppImage before reopening Tuki.");
    }
  }

  function send() {
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send("update:state", state);
  }
  function set(status: DesktopUpdate["status"], version?: string, percent?: number) {
    state = { ...state, status, version, percent, dismissed: !!version && version === dismissed };
    send();
  }
  async function download(version: string) {
    if (!supported || !ownsServer()) return set("manual", version);
    set("downloading", version);
    const envelope = await json(releases + "/download/v" + version + "/nightly.json");
    const file = authenticatedFile(
      envelope,
      version,
      process.platform === "win32" ? "win32" : "linux",
    );
    const updater = downloader(version, file, (p) => {
      if (state.percent !== p) set("downloading", version, p);
    });
    const result = await updater.checkForUpdates();
    if (!result?.isUpdateAvailable) throw Error("Update no longer available");
    const [path] = await updater.downloadUpdate();
    if (!path) throw Error("Missing installer");
    await checkBytes(path, file.sha512);
    prepared = { path, file, updater };
    set("ready", version);
  }
  async function run(action: UpdateAction, version?: string) {
    if (action === "enable" || action === "disable") {
      if (!supported) return;
      if (action === "enable") rmSync(disabled, { force: true });
      else writeFileSync(disabled, "");
      state.automatic = action === "enable";
      send();
      if (!state.automatic || state.status !== "available") return;
      action = "download";
      version = state.version;
    }
    if (action === "notes") {
      await shell.openExternal(state.version ? releases + "/tag/v" + state.version : releases);
      return;
    }
    if (action !== "check" && (!version || version !== state.version)) return;
    if (action === "dismiss") {
      dismissed = state.version;
      state.dismissed = true;
      send();
      return;
    }
    if (busy || state.status === "installing") return;
    const previous = state;
    busy = true;
    try {
      if (action === "check") {
        set("checking");
        const latest = newest(
          current,
          await json("https://api.github.com/repos/celium-io/tuki/releases?per_page=30"),
        );
        if (prepared && previous.version && (!latest || !gt(latest, previous.version)))
          return set("ready", previous.version);
        prepared = undefined;
        if (!latest) return set("current");
        if (!supported || !ownsServer()) return set("manual", latest);
        if (!state.automatic || dismissed === latest) return set("available", latest);
        await download(latest);
      } else if (action === "download" && version && state.status === "available") {
        await download(version);
      } else if (action === "restart" && version && prepared && state.status === "ready") {
        if (!ownsServer()) {
          prepared = undefined;
          return set("manual", version);
        }
        const win = window();
        if (!win) return;
        const choice = dialog.showMessageBoxSync(win, {
          type: "question",
          message: "Restart Tuki to update?",
          detail:
            "This will stop the local server and disconnect phones and other viewers. Finish work on all devices and quit other Tuki instances first.",
          buttons: ["Later", "Restart to update"],
          cancelId: 0,
          defaultId: 0,
        });
        if (choice !== 1) return;
        set("installing", version);
        const { path, file, updater } = prepared;
        await checkBytes(path, file.sha512);
        if (!ownsServer()) throw Error("Server changed during update");
        if (image) {
          await replaceImage(path, image, file.sha512, ownsServer);
          restartDigest = file.sha512;
          app.quit();
        } else {
          updater.once("error", () => {
            prepared = undefined;
            set("failed", version);
          });
          updater.quitAndInstall(true, true);
        }
      }
    } catch {
      if (action === "check" && prepared) return set("ready", previous.version);
      prepared = undefined;
      set("failed", state.version);
    } finally {
      busy = false;
    }
  }
  setInterval(() => void run("check"), 6 * 60 * 60 * 1000).unref();
  void run("check");
  return { send, run, restartAppImage };
}
