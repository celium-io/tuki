import type { BrowserWindow, MenuItemConstructorOptions } from "electron";

function zoom(label: string, accelerator: string, change: (level: number) => number) {
  return {
    label,
    accelerator,
    click(_item, window) {
      // Electron's own items zoom whatever has focus, which can be a browser page.
      const host = (window as BrowserWindow | undefined)?.webContents;
      if (host) host.zoomLevel = change(host.zoomLevel);
    },
  } satisfies MenuItemConstructorOptions;
}

/**
 * The Mac menu bar. macOS keeps Electron's default menu when an app sets none.
 * That menu closes or reloads the workspace when a page leaves ⌘W or ⌘R unhandled.
 */
export const macMenu: MenuItemConstructorOptions[] = [
  { role: "appMenu" },
  { label: "File", submenu: [{ role: "close", accelerator: "Shift+Command+W" }] },
  { role: "editMenu" },
  {
    label: "View",
    submenu: [
      zoom("Actual Size", "Command+0", () => 0),
      zoom("Zoom In", "Command+Plus", (level) => level + 0.5),
      zoom("Zoom Out", "Command+-", (level) => level - 0.5),
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  },
  {
    role: "window",
    submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
  },
];
