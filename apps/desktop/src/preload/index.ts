import { contextBridge, ipcRenderer } from "electron";
import { zoom } from "./zoom";
import type { HostWarning, InstallProgress, Native } from "@tuki/client/shared/view";

const colorScheme = () => getComputedStyle(document.documentElement).colorScheme;

// Keep the privileged Electron event inside the preload. Each subscription owns its listener.
function subscribe<Args extends unknown[]>(channel: string, handler: (...args: Args) => void) {
  const receive = (_event: Electron.IpcRendererEvent, ...args: Args) => handler(...args);
  ipcRenderer.on(channel, receive);
  return () => void ipcRenderer.off(channel, receive);
}

const threadWindow = process.argv.includes("--tuki-thread-window");
const api: Native = {
  windows: {
    open: (id) => ipcRenderer.invoke("window:open", id),
    alwaysOnTop: (enabled) => ipcRenderer.invoke("window:always-on-top", enabled),
    showMain: threadWindow ? () => ipcRenderer.invoke("window:main") : undefined,
  },
  threadWindow: threadWindow ? () => ipcRenderer.invoke("window:thread") : undefined,
  zoom,
  runningWork: (running) => ipcRenderer.send("work:running", running),
  updates: process.argv.includes("--tuki-nightly")
    ? {
        watch(listener) {
          const stop = subscribe("update:state", listener);
          void ipcRenderer.invoke("update:watch");
          return stop;
        },
        run: (action, version) => ipcRenderer.invoke("update:run", action, version),
      }
    : undefined,
  notifications: threadWindow
    ? undefined
    : {
        supported: () => ipcRenderer.invoke("notifications:supported"),
        badge: (count) => ipcRenderer.send("notifications:badge", count),
        show: (id, kind, context, silent) =>
          ipcRenderer.invoke("notifications:show", id, kind, context, silent),
        onOpen: (handler) => subscribe("notifications:open", handler),
      },
  backups: threadWindow
    ? undefined
    : {
        onDailyError(handler) {
          const stop = subscribe("backup:warning", handler);
          void ipcRenderer.invoke("backup:watch");
          return stop;
        },
        daily: (enabled) => ipcRenderer.invoke("backup:daily", enabled),
        export: () => ipcRenderer.invoke("backup:export"),
        review: () => ipcRenderer.invoke("backup:review"),
        restore: (id) => ipcRenderer.invoke("backup:restore", id),
        restored: () => ipcRenderer.invoke("backup:restored"),
        open: (profile) => ipcRenderer.invoke("backup:open", profile),
      },
  dictation:
    process.platform === "win32"
      ? {
          local: true,
          settings: (action) => ipcRenderer.invoke("dictation:settings", action),
          finish: () => ipcRenderer.send("dictation:finish"),
          async start(onActivity, words) {
            const stop = onActivity && subscribe("dictation:activity", onActivity);
            try {
              return await ipcRenderer.invoke("dictation:start", words);
            } finally {
              stop?.();
            }
          },
          cancel: () => ipcRenderer.send("dictation:cancel"),
        }
      : undefined,
  onHostWarning(handler) {
    let initial = true;
    const stop = subscribe("host:warning", (message?: HostWarning) => {
      initial = false;
      handler(message);
    });
    void ipcRenderer.invoke("host:warning").then((message) => {
      if (initial) handler(message);
    });
    return () => {
      initial = false;
      stop();
    };
  },
  endpoint: () => ipcRenderer.invoke("host:endpoint"),
  openExternal: (url) => ipcRenderer.invoke("links:external", url),
  chooseFolder: () => ipcRenderer.invoke("projects:choose"),
  catalog: () => ipcRenderer.invoke("agents:catalog"),
  detect: () => ipcRenderer.invoke("agents:detect"),
  async install(selection, report) {
    const ticket = crypto.randomUUID();
    const stop = subscribe("agents:progress", (id: string, progress: InstallProgress) => {
      if (id === ticket) report?.(progress);
    });
    try {
      return await ipcRenderer.invoke("agents:install", selection, colorScheme(), ticket);
    } finally {
      stop();
    }
  },
  automatic: (installId, enabled) =>
    ipcRenderer.invoke("agents:automatic", installId, enabled, enabled ? colorScheme() : undefined),
  bookmarks: {
    layout: (id, url, bounds) => ipcRenderer.invoke("bookmarks:layout", id, url, bounds),
    action: (id, command, tab) => ipcRenderer.invoke("bookmarks:action", id, command, tab),
    watch: (handler) => subscribe("bookmarks:state", handler),
  },
  browser: threadWindow
    ? {}
    : {
        setBindings: (bindings) => ipcRenderer.send("tuki:bindings", bindings),
        onWorkspaceShortcut: (handler) => subscribe("tuki:workspace:shortcut", handler),
        nativeKey: () => ipcRenderer.invoke("browser:native"),
        layout: (id, bounds) => ipcRenderer.invoke("browser:layout", id, bounds),
        onShortcut: (handler) => subscribe("tuki:browser:shortcut", handler),
      },
  exportThread: (content) => ipcRenderer.invoke("thread:export", content),
  localFiles: {
    editors: () => ipcRenderer.invoke("files:editors"),
    revealLabel:
      process.platform === "win32"
        ? "Show in Explorer"
        : process.platform === "darwin"
          ? "Show in Finder"
          : "Show in file manager",
    open: (input) => ipcRenderer.invoke("files:open", input),
  },
  copyImage: (bytes) => ipcRenderer.invoke("files:copy-image", bytes),
  saveFile: (name, bytes) => ipcRenderer.invoke("files:save", name, bytes),
  saveAttachment: (extension, data) => ipcRenderer.invoke("attachment:save", extension, data),
  visual: (html) => ipcRenderer.invoke("visual:create", html),
  releaseVisual: (url) => ipcRenderer.invoke("visual:release", url),
};
contextBridge.exposeInMainWorld("desktop", api);

if (process.platform === "darwin") {
  window.addEventListener("DOMContentLoaded", () => {
    document.documentElement.setAttribute("data-mac-titlebar", "");
  });
}

if (process.platform === "win32") {
  window.addEventListener("DOMContentLoaded", () => {
    const html = document.documentElement;
    html.setAttribute("data-windows-titlebar", "");
    const system = matchMedia("(prefers-color-scheme: light)");
    const sync = () => {
      const scheme = colorScheme();
      void ipcRenderer.invoke(
        "window:appearance",
        scheme === "light" || (scheme === "light dark" && system.matches),
      );
    };
    new MutationObserver(sync).observe(html, {
      attributeFilter: ["data-theme", "data-appearance"],
    });
    system.addEventListener("change", sync);
    sync();
  });
}
