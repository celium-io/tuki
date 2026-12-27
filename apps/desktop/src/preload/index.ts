import { contextBridge, ipcRenderer } from "electron";
import { browserApi } from "./browser";
import type { Native } from "@tuki/client/shared/view";
import type { SpeechActivity } from "@tuki/client/shared/platform";

const colorScheme = () => getComputedStyle(document.documentElement).colorScheme;

const api: Native = {
  notifications: {
    supported: () => ipcRenderer.invoke("notifications:supported"),
    show: (id, kind) => ipcRenderer.invoke("notifications:show", id, kind),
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
