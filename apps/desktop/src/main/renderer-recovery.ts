import { app, dialog, type BrowserWindow } from "electron";

// The server, microphone cleanup and native browser tabs belong to this window.
// Replace only its page. A guest tab has its own crash handling.
export function recoverRenderer(win: BrowserWindow) {
  const host = win.webContents;
  let lastCrash = -Infinity;
  let question: AbortController | undefined;
  let hung = false;
  let requested = false;
  let stopped = false;
  function cancel() {
    question?.abort();
    question = undefined;
  }
  function stop() {
    stopped = true;
    cancel();
    app.off("before-quit", stop);
  }
  win.once("closed", stop);
  win.once("query-session-end", stop);
  app.once("before-quit", stop);
  async function ask(unresponsive: boolean) {
    const controller = new AbortController();
    question = controller;
    const result = await dialog.showMessageBox(win, {
      type: "warning",
      message: unresponsive ? "Tuki isn’t responding" : "Tuki’s window stopped working again",
      detail: unresponsive
        ? "You can wait or reload the window. Unsaved edits may be lost."
        : "Retry keeps running work open. Quitting Tuki can stop running agents and jobs.",
      buttons: unresponsive ? ["Wait", "Reload"] : ["Retry", "Quit Tuki"],
      defaultId: 0,
      cancelId: 0,
      signal: controller.signal,
    });
    if (controller.signal.aborted || stopped || host.isDestroyed()) return;
    question = undefined;
    if (unresponsive) {
      if (result.response === 1 && hung) {
        requested = true;
        host.forcefullyCrashRenderer();
      }
    } else if (result.response === 0) win.reload();
    else app.quit();
  }
  host.on("unresponsive", () => {
    if (stopped || question || requested || host.isCrashed()) return;
    hung = true;
    void ask(true);
  });
  host.on("responsive", () => {
    if (hung) cancel();
    hung = false;
  });
  host.on("render-process-gone", (_, details) => {
    if (stopped || details.reason === "clean-exit") return;
    cancel();
    hung = false;
    const now = performance.now();
    const repeat = now - lastCrash < 60000;
    lastCrash = now;
    if (repeat && !requested) void ask(false);
    else win.reload();
    requested = false;
  });
}
