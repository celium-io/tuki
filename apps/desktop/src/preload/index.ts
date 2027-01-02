import { contextBridge, ipcRenderer } from "electron";
import { zoom } from "./zoom";
import { browserApi } from "./browser";
import type { HostWarning, Native } from "@tuki/client/shared/view";
import type { SpeechActivity } from "@tuki/client/shared/platform";

const colorScheme = () => getComputedStyle(document.documentElement).colorScheme;

const api: Native = {
  zoom,
  runningWork: (running) => ipcRenderer.send("work:running", running),
  updates: process.argv.includes("--tuki-nightly")
    ? {
        watch(listener) {
          const receive = (
            _event: Electron.IpcRendererEvent,
            value: import("@tuki/client/shared/platform").DesktopUpdate,
          ) => listener(value);
          ipcRenderer.on("update:state", receive);
          void ipcRenderer.invoke("update:watch");
          return () => void ipcRenderer.removeListener("update:state", receive);
        },
        run: (action, version) => ipcRenderer.invoke("update:run", action, version),
      }
    : undefined,
  notifications: {
    supported: () => ipcRenderer.invoke("notifications:supported"),
    badge: (count) => ipcRenderer.send("notifications:badge", count),
    show: (id, kind, context, silent) =>
      ipcRenderer.invoke("notifications:show", id, kind, context, silent),
    onOpen(handler) {
      const open = (_event: Electron.IpcRendererEvent, id: Parameters<typeof handler>[0]) =>
        handler(id);
      ipcRenderer.on("notifications:open", open);
      return () => {
        ipcRenderer.removeListener("notifications:open", open);
      };
    },
  },
  backups: {
    onDailyError(handler) {
      const update = (
        _event: Electron.IpcRendererEvent,
        warning?: import("@tuki/client/shared/platform").BackupWarning,
      ) => handler(warning);
      ipcRenderer.on("backup:warning", update);
      void ipcRenderer.invoke("backup:watch");
      return () => void ipcRenderer.removeListener("backup:warning", update);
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
            const update = (_event: Electron.IpcRendererEvent, activity: SpeechActivity) =>
              onActivity?.(activity);
            ipcRenderer.on("dictation:activity", update);
            try {
              return await ipcRenderer.invoke("dictation:start", words);
            } finally {
              ipcRenderer.removeListener("dictation:activity", update);
            }
          },
          cancel: () => ipcRenderer.send("dictation:cancel"),
        }
      : undefined,
  onHostWarning(handler) {
    let initial = true;
    const update = (_event: Electron.IpcRendererEvent, message?: HostWarning) => {
      initial = false;
      handler(message);
    };
    ipcRenderer.on("host:warning", update);
    void ipcRenderer.invoke("host:warning").then((message) => {
      if (initial) handler(message);
    });
    return () => {
      initial = false;
      ipcRenderer.off("host:warning", update);
    };
  },
  endpoint: () => ipcRenderer.invoke("host:endpoint"),
  openExternal: (url) => ipcRenderer.invoke("links:external", url),
  chooseFolder: () => ipcRenderer.invoke("projects:choose"),
  catalog: () => ipcRenderer.invoke("agents:catalog"),
  detect: () => ipcRenderer.invoke("agents:detect"),
  async install(selection, report) {
    const ticket = crypto.randomUUID();
    const update = (
      _: Electron.IpcRendererEvent,
      id: string,
      progress: import("@tuki/client/shared/view").InstallProgress,
    ) => {
      if (id === ticket) report?.(progress);
    };
    ipcRenderer.on("agents:progress", update);
    try {
      return await ipcRenderer.invoke("agents:install", selection, colorScheme(), ticket);
    } finally {
      ipcRenderer.removeListener("agents:progress", update);
    }
  },
  automatic: (installId, enabled) =>
    ipcRenderer.invoke("agents:automatic", installId, enabled, enabled ? colorScheme() : undefined),
  browser: browserApi,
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
