import { installedEditors, openLocalFile } from "./editors";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  Menu,
  Notification,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  utilityProcess,
} from "electron";
import { z } from "zod";
import { webLink } from "@tuki/client/shared/webLink";
import type { HostWarning, MarkdownSave } from "@tuki/client/shared/view";
import pngIcon from "./tuki.png?asset";
import smallIcon from "./tray.png?asset";
import windowsIcon from "./tuki.ico?asset&asarUnpack";

import { waitingIcon } from "./waitingIcon";
import { installTextMenu } from "./text-menu";
import { installPhoneTray, revealWindow } from "./phone-tray";
import { windowPlacement } from "./window-state";
import { WorkspaceWindows } from "./workspace-windows";
import { desktopUpdates } from "./updates";
import { agents } from "./agents";
import { agentReviewer } from "./agent-review";
import { installed, setAutomatic } from "./registry";

import { recoverRenderer } from "./renderer-recovery";
import { pageShortcuts } from "./native-page";
import { installBookmarks } from "./bookmarks";
import { installBrowserHost } from "./browser-host";
import { configureProfile, devUrl, runtime, startServer, takeContextReview } from "./server";
import { ProfileError } from "./launcher";
import { macMenu } from "./menu";
import { installVisuals } from "./visuals";
import { run, speechModels } from "./speech-models";
import type { SpeechProcess } from "./speech-engine";
import { installDictation } from "./dictation";
import { openRecorder, recorderScheme } from "./recorder";
import { installBackups, startBackups } from "./backups";
import { mainFrameHandler } from "./main-frame";

const icon = process.platform === "win32" ? windowsIcon : pngIcon;
const trayIcon = process.platform === "win32" ? windowsIcon : smallIcon;
const background = process.env.TUKI_BACKGROUND_WINDOW === "1";

// Install before profile selection and recovery. Tests that exercise a native
// interaction supply their own reply. Never wait for input on a hidden window.
if (background) {
  // Hidden pages can stop painting, stalling hover and clipped screenshots.
  // Subscribe once the renderer exists, including embedded tabs and reloads.
  app.on("web-contents-created", (_, contents) => {
    contents.on("dom-ready", () => contents.beginFrameSubscription(true, () => {}));
  });
  // Accessory apps can create hidden windows without a Dock icon.
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
  dialog.showMessageBox = async (...args: unknown[]) => {
    console.error("Unexpected native prompt during background execution.");
    app.quit();
    const options = args.at(-1) as Electron.MessageBoxOptions;
    return { response: options.cancelId ?? -1, checkboxChecked: false };
  };
  dialog.showErrorBox = (title) => console.error(title);
  app.setBadgeCount = () => false;
  if (process.platform === "win32") BrowserWindow.prototype.setOverlayIcon = () => {};
  Notification.isSupported = () => false;
  Notification.prototype.show = () => {};
  Menu.prototype.popup = () => {};
  shell.openExternal = async () => {
    throw new Error("External links are disabled in background mode.");
  };
  shell.showItemInFolder = () => {
    throw new Error("File reveal is disabled in background mode.");
  };
}

protocol.registerSchemesAsPrivileged([
  { scheme: "tuki-visual", privileges: { standard: true, secure: true } },
  recorderScheme,
]);

async function main() {
  if (app.isPackaged) {
    app.setName("Tuki (Beta)");
    if (process.platform === "win32") app.setAppUserModelId("app.tuki.desktop");
  }
  const dataDir = configureProfile();
  if (!app.requestSingleInstanceLock()) return app.quit();
  let reveal: (() => void) | undefined;
  let requested = false;
  let reopen: (() => void) | undefined;
  app.on("second-instance", () => {
    if (reveal) reveal();
    else if (reopen) reopen();
    else requested = true;
  });
  await app.whenReady();
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate(macMenu) : null);
  session.defaultSession.on("will-download", (event) => event.preventDefault());
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  const windows = new WorkspaceWindows();
  app.on("before-quit", (event) => {
    if (windows.threads.size) {
      event.preventDefault();
      windows.closeThreads(() => app.quit());
    } else windows.quit();
  });
  powerMonitor.on("shutdown", () => windows.quit());
  const warn = (warning?: HostWarning) => {
    windows.main?.webContents.send("host:warning", warning);
    for (const win of windows.threads) win.webContents.send("host:warning", warning);
  };
  let progress: BrowserWindow | undefined;
  let nextProgress = Date.now() + 2000;
  function restoring(completed: number, total: number) {
    if (background || Date.now() < nextProgress) return;
    nextProgress = Date.now() + 200;
    if (!progress) {
      // Keep the launcher independent of the workspace and its credentials.
      progress = new BrowserWindow({
        width: 390,
        height: 145,
        resizable: false,
        closable: false,
        minimizable: false,
        show: false,
        icon,
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
      });
      progress.once("ready-to-show", () => progress?.showInactive());
      void progress.loadURL(
        "data:text/html;charset=utf-8," +
          encodeURIComponent(
            '<meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body style="font: 15px system-ui;padding: 16px">Opening your conversations…<progress style="display:block;width:100%;margin-top:12px"></progress>',
          ),
      );
    }
    progress.setTitle("Tuki · " + completed + " of " + total + " conversations");
    progress.setProgressBar(completed / total);
  }
  let starting = startServer(dataDir, "launch", warn, restoring);
  // Closing the last progress window must not quit the app before the workspace appears.
  const keepLaunching = () => {};
  const first = await starting.finally(() => {
    if (progress) {
      app.once("window-all-closed", keepLaunching);
      const win = progress;
      progress = undefined;
      win.destroy();
      app.off("window-all-closed", keepLaunching);
    }
  });
  if (!first) return app.quit();
  let server = first;
  let reconnecting = false;
  const updates = desktopUpdates(
    dataDir,
    () => windows.main,
    () => !reconnecting && !!server.stop,
  );
  const providers = agents(dataDir, runtime.packaged ? runtime : undefined);
  const backups = startBackups(dataDir);
  // On Windows, exiting Electron can terminate its child before profile cleanup.
  // Wait for the current launch, including a restart already in progress.
  let quitting = false;
  app.on("will-quit", function shutdown(event) {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    const finish = () => {
      app.off("will-quit", shutdown);
      setImmediate(() => app.quit());
    };
    void starting
      .then(async (current) => {
        if (!current?.stop) return;
        await current.stop();
        await updates?.restartAppImage();
      })
      .then(finish, finish);
  });
  let browser: ReturnType<typeof installBrowserHost> | undefined;
  let removeTray: (() => void) | undefined;

  function createWindow(hash?: string, thread?: string) {
    const placement = windowPlacement(dataDir, background, screen);
    const win = new BrowserWindow({
      title: "Tuki",
      icon,
      ...(process.platform === "darwin" && {
        titleBarStyle: "hidden",
        trafficLightPosition: { x: 14, y: 13 },
      }),
      ...(process.platform === "win32" && {
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#00000000", symbolColor: "#e7ebf5", height: 40 },
      }),
      ...(thread
        ? {
            width: 520,
            height: 720,
            minWidth: 360,
            minHeight: 360,
            ...(background && { focusable: false, skipTaskbar: true }),
          }
        : placement.options),
      backgroundColor: "#080b16",
      show: false,
      webPreferences: {
        backgroundThrottling: !background,
        preload: join(__dirname, "../preload/index.js"),
        additionalArguments: thread ? ["--tuki-thread-window"] : updates ? ["--tuki-nightly"] : [],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (thread) windows.addThread(win);
    else windows.addMain(win);
    const show = () => revealWindow(win, background);
    installTextMenu(win);
    if (!thread) win.on("close", () => placement.remember?.(win));
    win.once("query-session-end", () => windows.quit());
    win.once("session-end", () => windows.quit());
    const host = win.webContents;
    host.setWindowOpenHandler(() => ({ action: "deny" }));
    const shortcuts = pageShortcuts(host);
    const tabs = thread ? undefined : installBrowserHost(win, shortcuts);
    installBookmarks(win, shortcuts);
    if (tabs) {
      browser = tabs;
      if (server.native) tabs.connect(server.hostUrl);
      win.once("closed", () => {
        reveal = undefined;
        removeTray?.();
        removeTray = undefined;
        tabs.dispose();
        if (browser === tabs) browser = undefined;
      });
    }
    installVisuals(win);
    if (process.platform === "win32") {
      // The engine is a native module. Packaged builds keep it outside the app archive.
      const engine = app.isPackaged ? join(process.resourcesPath, "speech/engine.js") : __filename;
      const models = speechModels(join(dataDir, "dictation"), (config) =>
        utilityProcess.fork(
          join(__dirname, "recognizer.js"),
          [JSON.stringify({ engine, ...config } satisfies SpeechProcess)],
          {
            serviceName: "Tuki speech",
            stdio: "ignore",
            // Electron rejects the whole environment if one value is undefined.
            env: {
              ...process.env,
              ...(config.graphics && { GGML_VK_VISIBLE_DEVICES: String(config.graphics) }),
            },
          },
        ),
      );
      installDictation(win, models, run, openRecorder);
    }
    recoverRenderer(win);
    const handle = mainFrameHandler(host);
    handle("window:always-on-top", (_event, enabled) => {
      if (enabled !== undefined) win.setAlwaysOnTop(z.boolean().parse(enabled));
      return win.isAlwaysOnTop();
    });
    handle("window:open", (_event, id) => {
      if (quitting) return;
      createWindow(undefined, z.string().min(1).max(256).parse(id));
    });
    if (thread) {
      handle("window:thread", () => thread);
      handle("window:main", () => reveal?.());
    }
    let closing = false;
    host.on("will-prevent-unload", (event) => {
      // Keep the normal desktop reload path, which recovers edits in
      // session storage. A deferred close destroys that storage.
      if (!closing) return event.preventDefault();
      closing = false;
      if (!thread) show();
      const discard = dialog.showMessageBoxSync(win, {
        type: "warning",
        message: "This window has unsaved changes.",
        detail: "Keep it open until the changes sync, or discard them.",
        buttons: ["Keep open", "Discard changes"],
        defaultId: 0,
        cancelId: 0,
      });
      if (discard === 1) event.preventDefault();
      else {
        windows.cancelQuit();
        if (thread) show();
        else reveal?.();
      }
    });
    if (process.platform === "win32") {
      handle("window:appearance", (_event, light) => {
        win.setTitleBarOverlay({ symbolColor: light === true ? "#181b26" : "#e7ebf5" });
      });
    }
    if (!thread) installBackups(win, backups);
    if (updates && !thread) {
      handle("update:watch", () => updates.send());
      handle("update:run", (_event, action, version) => {
        return updates.run(
          z
            .enum(["check", "download", "dismiss", "notes", "restart", "enable", "disable"])
            .parse(action),
          z.string().optional().parse(version),
        );
      });
    }
    handle("links:external", (_event, value: unknown) => {
      const url = webLink(value);
      if (!url) throw new Error("Choose a valid HTTP or HTTPS link.");
      return shell.openExternal(url);
    });
    handle("notifications:supported", () => Notification.isSupported());
    host.ipc.on("notifications:badge", (event, value) => {
      if (event.senderFrame !== host.mainFrame || !Number.isSafeInteger(value) || value < 0) return;
      const count = value;
      if (process.platform === "win32") {
        win.setOverlayIcon(count ? waitingIcon(count) : null, count + " waiting threads");
      } else app.setBadgeCount(count);
    });
    handle("notifications:show", (_event, target, type, context, silent) => {
      const kind = z
        .enum(["attention", "approval", "question", "completed", "failure", "workflow"])
        .parse(type);
      const key = z.string().min(1).max(256);
      const id =
        kind === "workflow"
          ? z.strictObject({ workflowId: key, runId: key, stepId: key }).parse(target)
          : key.parse(target);
      if (!Notification.isSupported()) return;
      const alert = new Notification({
        title: context ? z.string().max(160).parse(context) : "Tuki",
        silent: silent === true,
        body: {
          workflow: "A workflow needs your attention.",
          attention: "A thread needs your attention.",
          approval: "Approval needed.",
          question: "A question needs your answer.",
          completed: "A turn finished.",
          failure: "A turn failed.",
        }[kind],
      });
      alert.once("click", () => {
        if (win.isDestroyed()) return;
        show();
        host.send("notifications:open", id);
      });
      alert.show();
    });
    handle("host:warning", () => server.warning());
    handle("host:endpoint", () => server.endpoint());
    handle("projects:choose", async () => {
      const { filePaths } = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
      if (filePaths[0]) return realpath(filePaths[0]);
    });
    handle("agents:catalog", () => providers.catalog());
    handle("agents:detect", () => providers.detect());
    const reviewAgent = agentReviewer(win, background);
    handle("agents:automatic", async (event, installId, enabled, scheme) => {
      const base = join(dataDir, "agents");
      const record = await installed(base, z.uuid().parse(installId));
      if (!record.scope) return null;
      if (enabled === undefined || z.boolean().parse(enabled) === record.automatic)
        return record.automatic;
      if (enabled) {
        const approved = await reviewAgent(
          event,
          {
            kind: "automatic",
            name: record.name,
            details: [["Installed", record.name + " " + record.version]],
          },
          scheme,
        );
        if (!approved) return false;
      }
      await setAutomatic(base, record.installId, enabled);
      return enabled;
    });
    handle("agents:install", (event, selection, scheme, ticket) => {
      const id = z.uuid().parse(ticket);
      return providers.install(
        selection,
        (review) => reviewAgent(event, review, scheme),
        (progress) => {
          if (!host.isDestroyed()) host.send("agents:progress", id, progress);
        },
      );
    });
    handle("files:editors", () => installedEditors());
    handle("files:open", (_event, input) => {
      return openLocalFile(
        input,
        (path) => shell.showItemInFolder(path),
        async (root, path) => {
          const { url, token } = await server.endpoint();
          const local = new URL("/admin", url);
          local.protocol = "http:";
          const command = {
            type: "query",
            root,
            query: { type: "locate", path },
          } satisfies import("@tuki/protocol").WorkspaceCommand;
          const response = await fetch(local, {
            method: "POST",
            headers: { authorization: "Bearer " + token },
            body: JSON.stringify(command),
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) throw Error("Reopen a file inside the project.");
          return z
            .object({ type: z.literal("location"), absolute: z.string() })
            .parse(await response.json()).absolute;
        },
      );
    });
    handle("files:copy-image", (_event, bytes) => {
      if (!(bytes instanceof Uint8Array) || bytes.length < 33 || bytes.length > 64 * 1024 * 1024)
        throw Error("Cannot copy this picture.");
      const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (
        png.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
        png.readUInt32BE(16) * png.readUInt32BE(20) > 32000000
      )
        throw Error("Choose a smaller picture.");
      return clipboard.write([
        new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) }),
      ]);
    });
    handle("files:save", async (_event, name, bytes) => {
      if (!(bytes instanceof Uint8Array) || bytes.length > 64 * 1024 * 1024)
        throw Error("File exceeds the download limit.");
      const defaultPath = z
        .string()
        .min(1)
        .max(255)
        .regex(/^[^\\/:\p{Cc}]+$/u)
        .parse(name);
      if (defaultPath === "." || defaultPath === "..") throw Error("Choose another name.");
      const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath });
      if (!canceled && filePath) await writeFile(filePath, bytes);
    });
    handle("attachment:save", async (_event, extension, data) => {
      const ext = z.enum(["csv", "pdf", "txt"]).parse(extension);
      const encoded = z
        .string()
        .max(32 * 1024 * 1024)
        .pipe(z.base64())
        .parse(data);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: "attachment." + ext,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!canceled && filePath) await writeFile(filePath, Buffer.from(encoded, "base64"));
    });
    handle("thread:export", async (_event, content): Promise<MarkdownSave> => {
      const markdown = z.string().parse(content);
      try {
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          defaultPath: "conversation.md",
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
        if (canceled) return "canceled";
        if (!filePath) return "failed";
        await writeFile(filePath, markdown);
        return "saved";
      } catch {
        return "failed";
      }
    });
    if (!thread) {
      if (
        server.stop &&
        process.env.TUKI_REMOTE_ORIGIN?.trim() &&
        process.env.TUKI_REMOTE_PORT?.trim()
      )
        removeTray = installPhoneTray(win, trayIcon, background, () => windows.quitting);
      // The phone tray runs first. Only a window close that stops our server
      // needs confirmation. Programmatic quit (including installers) bypasses it.
      let running = false;
      let confirming: AbortController | undefined;
      host.ipc.on("work:running", (event, value) => {
        if (event.senderFrame === host.mainFrame) running = value === true;
      });
      function allowClose() {
        confirming?.abort();
        win.off("close", confirmClose);
      }
      function confirmClose(event: Electron.Event) {
        if (
          windows.quitting ||
          event.defaultPrevented ||
          !running ||
          !server.stop ||
          process.platform === "darwin"
        )
          return;
        event.preventDefault();
        if (!win.isVisible()) reveal?.();
        if (confirming) return;
        const controller = new AbortController();
        confirming = controller;
        void dialog
          .showMessageBox(win, {
            type: "warning",
            message: "Stop running work and quit Tuki?",
            detail:
              "Closing Tuki stops active agents and project jobs. An interrupted task may need review when you reopen Tuki.",
            buttons: ["Keep working", "Stop work and quit"],
            defaultId: 0,
            cancelId: 0,
            signal: controller.signal,
          })
          .then(({ response }) => {
            if (response === 1 && !controller.signal.aborted && !win.isDestroyed()) {
              windows.quit();
              win.close();
            }
          })
          .catch(() => console.warn("Could not display the quit confirmation."))
          .finally(() => {
            confirming = undefined;
          });
      }
      win.on("close", confirmClose);
      win.once("query-session-end", allowClose);
      win.once("session-end", allowClose);
      powerMonitor.once("shutdown", allowClose);
      win.once("closed", () => {
        confirming?.abort();
        powerMonitor.off("shutdown", allowClose);
      });
    }
    win.on("close", (event) => {
      closing = !event.defaultPrevented;
    });
    win.once("ready-to-show", () => {
      if (thread) {
        if (!background) win.show();
        return;
      }
      if (placement.maximized) win.maximize();
      reveal = () => windows.reveal(show);
      if (requested) reveal();
      else if (!background) win.show();
      requested = false;
    });
    const load = () => {
      if (win.isDestroyed() || quitting) return;
      if (devUrl) void win.loadURL(devUrl);
      else void win.loadFile(join(__dirname, "../renderer/index.html"), { hash });
    };
    // On Windows the first renderer can die without Electron noticing. A
    // separate, opaque initial document puts the workspace in a fresh process.
    if (process.platform === "win32") {
      void win
        .loadURL("data:text/html,<title>Tuki</title><body style='background:%23080b16'>")
        .then(load, load);
    } else load();
  }
  reopen = () => {
    if (!quitting && !windows.main) createWindow();
  };
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    if (reveal) reveal();
    else reopen?.();
  });
  createWindow(await takeContextReview());
  // A fresh URL is issued for each connection. The renderer never resends a prompt.
  let lastRestart = 0;
  let restartIssue: string | undefined;
  while (true) {
    await server.exited;
    reconnecting = true;
    if (quitting) return;
    let retry = !server.stop || Date.now() - lastRestart < 10_000;
    while (!quitting) {
      if (retry) {
        const { response } = await dialog.showMessageBox({
          type: "error",
          message: "Tuki lost its local server",
          detail:
            restartIssue ??
            "Retry to reconnect to your conversations. Tuki won’t resend any messages.",
          buttons: ["Retry", "Quit Tuki"],
          defaultId: 0,
          cancelId: 1,
        });
        if (quitting) return;
        if (response === 1) return app.quit();
      }
      lastRestart = Date.now();
      starting = startServer(dataDir, "restart", warn);
      try {
        const next = await starting;
        if (quitting) return;
        if (next) {
          restartIssue = undefined;
          server = next;
          reconnecting = false;
          warn(server.warning());
          break;
        }
      } catch (error) {
        if (quitting) return;
        restartIssue = error instanceof ProfileError ? error.message : undefined;
      }
      retry = true;
    }
    // A standalone host may have acquired the profile during the restart.
    if (!server.stop) {
      removeTray?.();
      removeTray = undefined;
    }
    if (server.native) browser?.connect(server.hostUrl);
  }
}

void main().catch(async (error: unknown) => {
  if (background) {
    console.error(
      "Tuki could not start in background mode.",
      error instanceof Error ? error.name : "Unknown error",
    );
    return app.quit();
  }
  if (error instanceof ProfileError) {
    await app.whenReady();
    const { response } = await dialog.showMessageBox({
      type: "error",
      message: "Tuki could not start",
      detail: error.message,
      buttons: ["Close", "Open profile folder"],
      cancelId: 0,
    });
    if (response === 1) await shell.openPath(error.folder);
  } else dialog.showErrorBox("Tuki could not start", String(error));
  app.quit();
});
