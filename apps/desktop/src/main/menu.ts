import type { BrowserWindow, MenuItemConstructorOptions } from "electron";

function zoom(
  label: string,
  accelerator: string,
  action: import("@tuki/client/shared/zoom").ZoomAction,
) {
  return {
    label,
    accelerator,
    click(_item, window) {
      // Electron's own items zoom whatever has focus, which can be a browser page.
      const host = (window as BrowserWindow | undefined)?.webContents;
      host?.send("tuki:zoom", action);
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
