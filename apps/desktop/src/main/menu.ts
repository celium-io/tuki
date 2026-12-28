import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import type { BrowserShortcut } from "@tuki/client/shared/browser";

function zoom(label: string, accelerator: string, action: BrowserShortcut) {
  return {
    label,
    accelerator,
    click(_item, window) {
      const host = (window as BrowserWindow | undefined)?.webContents;
      // The menu takes these keys before a browser page can, so say where the focus is.
      host?.send("menu:zoom", action, !host.isFocused());
    },
  } satisfies MenuItemConstructorOptions;
}

/**
 * The Mac menu bar. macOS keeps Electron's default menu when an app sets none.
 * Its items take ⌘W, ⌘R and the zoom keys before the Browser panel sees them.
 */
export const macMenu: MenuItemConstructorOptions[] = [
  { role: "appMenu" },
  { label: "File", submenu: [{ role: "close", accelerator: "Shift+Command+W" }] },
  { role: "editMenu" },
  {
    label: "View",
    submenu: [
      zoom("Actual Size", "Command+0", "zoomReset"),
      zoom("Zoom In", "Command+Plus", "zoomIn"),
      zoom("Zoom Out", "Command+-", "zoomOut"),
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  },
  {
    role: "window",
    submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
  },
];
