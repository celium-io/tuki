import { ipcRenderer, webFrame } from "electron";
import type { BrowserBounds, BrowserShortcut } from "@tuki/client/shared/browser";

const shortcuts = "tuki:browser:shortcut";

/** The desktop app's native extras. Every client controls tabs over the server's socket. */
export const browserApi = {
  nativeKey: (): Promise<string> => ipcRenderer.invoke("browser:native"),
  layout: (id: string, bounds: BrowserBounds | null): Promise<void> =>
    ipcRenderer.invoke("browser:layout", id, bounds),
  onShortcut(callback: (action: BrowserShortcut) => void) {
    const listener = (_event: Electron.IpcRendererEvent, action: BrowserShortcut) =>
      callback(action);
    ipcRenderer.on(shortcuts, listener);
    return () => {
      ipcRenderer.removeListener(shortcuts, listener);
    };
  },
};

/** Zoom the browser page if the panel has focus. Otherwise zoom Tuki. */
export function menuZoom(
  event: Electron.IpcRendererEvent,
  action: BrowserShortcut,
  pageFocused: boolean,
) {
  const inPanel = pageFocused || document.activeElement?.closest(".tuki-browser");
  if (inPanel && ipcRenderer.emit(shortcuts, event, action)) return;
  const level = webFrame.getZoomLevel();
  webFrame.setZoomLevel(
    action === "zoomReset" ? 0 : action === "zoomIn" ? level + 0.5 : level - 0.5,
  );
}
