import { ipcRenderer } from "electron";
import type { BrowserBounds, BrowserShortcut } from "@tuki/client/shared/browser";

/** The desktop app's native extras. Every client controls tabs over the server's socket. */
export const browserApi = {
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
