import type { MenuItemConstructorOptions } from "electron";

/**
 * The Mac menu bar. macOS keeps Electron's default menu when an app sets none.
 * Its Close and Reload items take ⌘W and ⌘R whenever no browser tab handles them.
 */
export const macMenu: MenuItemConstructorOptions[] = [
  { role: "appMenu" },
  { label: "File", submenu: [{ role: "close", accelerator: "Shift+Command+W" }] },
  { role: "editMenu" },
  {
    label: "View",
    submenu: [
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  },
  {
    role: "window",
    submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
  },
];
