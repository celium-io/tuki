import type { BrowserWindow } from "electron";

// Only workspace windows participate. A splash screen or an agent review
// dialog must never keep a closed workspace alive.
export class WorkspaceWindows {
  main?: BrowserWindow;
  readonly threads = new Set<BrowserWindow>();
  private hidden = false;
  quitting = false;
  private finishQuit?: () => void;

  addMain(win: BrowserWindow) {
    this.main = win;
    win.on("show", () => {
      this.hidden = false;
    });
    win.on("close", (event) => {
      if (this.quitting || !this.threads.size || event.defaultPrevented) return;
      event.preventDefault();
      this.hidden = true;
      win.hide();
    });
    win.once("closed", () => {
      this.main = undefined;
      this.hidden = false;
    });
  }

  addThread(win: BrowserWindow) {
    this.threads.add(win);
    win.once("closed", () => {
      this.threads.delete(win);
      if (this.finishQuit && !this.threads.size) {
        const finish = this.finishQuit;
        this.finishQuit = undefined;
        setImmediate(finish);
        return;
      }
      // Give the existing tray and running-work policy the final close.
      if (this.hidden && !this.threads.size && !this.quitting) this.main?.close();
    });
  }

  // A renderer may refuse to unload. Let it do that before dismantling
  // the main window, including its tray and server shutdown listeners.
  closeThreads(finish: () => void) {
    if (this.finishQuit) return;
    this.finishQuit = finish;
    for (const win of this.threads) win.close();
  }

  cancelQuit() {
    this.finishQuit = undefined;
    this.quitting = false;
  }

  reveal(show: (win: BrowserWindow) => void) {
    if (!this.main || this.quitting) return;
    this.hidden = false;
    show(this.main);
  }

  quit() {
    this.quitting = true;
  }
}
