import { app, Menu, powerMonitor, Tray, type BrowserWindow } from "electron";

export function revealWindow(win: BrowserWindow, background: boolean) {
  if (background) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

export function installPhoneTray(
  win: BrowserWindow,
  trayIcon: string,
  background: boolean,
  quitting: () => boolean,
) {
  const show = () => revealWindow(win, background);
  let tray: Tray | undefined;
  let menu: Menu | undefined;
  function hide(event: Electron.Event) {
    if (event.defaultPrevented || quitting()) return;
    if (!menu) {
      try {
        menu = Menu.buildFromTemplate([
          { label: "Open", click: show },
          { label: "Quit", click: () => app.quit() },
        ]);
        if (!background) {
          tray = new Tray(trayIcon);
          tray.setToolTip("Tuki");
          tray.setContextMenu(menu);
          tray.on("click", show);
        }
      } catch {
        console.warn("Tuki could not create a tray menu. Closing the window normally.");
        tray?.destroy();
        tray = undefined;
        menu = undefined;
        return;
      }
    }
    event.preventDefault();
    win.hide();
  }
  const allowClose = () => win.off("close", hide);
  win.on("close", hide);
  // Windows logoff and shutdown can skip Electron's before-quit event.
  win.once("query-session-end", allowClose);
  win.once("session-end", allowClose);
  powerMonitor.once("shutdown", allowClose);
  app.on("activate", show);
  return () => {
    allowClose();
    win.off("query-session-end", allowClose);
    win.off("session-end", allowClose);
    powerMonitor.off("shutdown", allowClose);
    app.off("activate", show);
    tray?.destroy();
    if (!win.isDestroyed() && !win.isVisible()) show();
  };
}
