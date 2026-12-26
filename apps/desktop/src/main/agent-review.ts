import { join } from "node:path";
import { BrowserWindow } from "electron";
import type { AgentReview } from "./agents";
import markup from "./agent-review.html?raw";

// Only this child can answer its own review. The requesting window has no
// approval channel and never supplies a command, download URL or review text.
export function agentReviewer(parent: BrowserWindow, background: boolean) {
  let active = false;
  const host = parent.webContents;
  return async (request: Electron.IpcMainInvokeEvent, review: AgentReview, scheme: unknown) => {
    if (parent.isDestroyed() || request.senderFrame !== host.mainFrame) return false;
    if (active) throw new Error("Finish the open provider review first.");
    const win = new BrowserWindow({
      parent,
      modal: true,
      title: "Tuki · Review provider",
      frame: false,
      resizable: false,
      skipTaskbar: true,
      show: false,
      width: 500,
      height: review.kind === "automatic" ? 330 : 450,
      ...(background && { x: -20_000, y: -20_000 }),
      backgroundColor: scheme === "light" ? "#ffffff" : "#101421",
      webPreferences: {
        preload: join(__dirname, "../preload/agent-review.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    active = true;
    const cancel = () => win.destroy();
    host.once("did-start-loading", cancel);
    host.once("destroyed", cancel);
    try {
      const child = win.webContents;
      child.setWindowOpenHandler(() => ({ action: "deny" }));
      child.on("will-navigate", (event) => event.preventDefault());
      return await new Promise<boolean>((resolve, reject) => {
        win.once("closed", () => resolve(false));
        child.once("render-process-gone", cancel);
        child.once("preload-error", () => reject(new Error("Could not open provider review.")));
        child.ipc.once("provider:decision", (event, approved) => {
          resolve(event.senderFrame === child.mainFrame && approved === true);
        });
        win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(markup)).then(() => {
          if (win.isDestroyed()) return;
          child.send(
            "provider:review",
            review,
            scheme === "light" || scheme === "dark" ? scheme : "light dark",
          );
          if (background) win.showInactive();
          else win.show();
        }, reject);
      });
    } finally {
      host.removeListener("did-start-loading", cancel);
      host.removeListener("destroyed", cancel);
      if (!win.isDestroyed()) win.destroy();
      active = false;
    }
  };
}
