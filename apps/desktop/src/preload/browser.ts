import { ipcRenderer } from "electron";
import type { BrowserBounds, BrowserShortcut } from "@tuki/client/shared/browser";

/** The desktop app's native extras. Every client controls tabs over the server's socket. */
export const browserApi = {
  setBindings(bindings: import("@tuki/client/shared/keys").Bindings) {
    ipcRenderer.send("tuki:bindings", bindings);
  },
  onWorkspaceShortcut(
    callback: (
      action: import("@tuki/client/shared/keys").CommandId,
      code: string,
      key: string,
    ) => void,
  ) {
    const listener = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof callback>) =>
      callback(...args);
    ipcRenderer.on("tuki:workspace:shortcut", listener);
    return () => {
      ipcRenderer.removeListener("tuki:workspace:shortcut", listener);
    };
  },
  nativeKey: (): Promise<string> => ipcRenderer.invoke("browser:native"),
  layout: (id: string, bounds: BrowserBounds | null): Promise<void> =>
    ipcRenderer.invoke("browser:layout", id, bounds),
  onShortcut(callback: (action: BrowserShortcut) => void) {
    const listener = (_event: Electron.IpcRendererEvent, action: BrowserShortcut) =>
      callback(action);
    ipcRenderer.on("tuki:browser:shortcut", listener);
    return () => {
      ipcRenderer.removeListener("tuki:browser:shortcut", listener);
    };
  },
};
