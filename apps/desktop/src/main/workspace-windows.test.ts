import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { BrowserWindow } from "electron";
import { WorkspaceWindows } from "./workspace-windows.ts";

function workspace() {
  const events = new EventEmitter();
  const hide = test.mock.fn();
  const close = test.mock.fn(() => {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    events.emit("close", event);
    if (!event.defaultPrevented) events.emit("closed");
  });
  const win = Object.assign(events, { hide, close }) as unknown as BrowserWindow;
  return { win, close, hide };
}

test("closing the main window defers the final close until the last conversation closes", () => {
  const windows = new WorkspaceWindows();
  const main = workspace();
  const first = workspace();
  const second = workspace();
  windows.addMain(main.win);
  windows.addThread(first.win);
  windows.addThread(second.win);
  main.close();
  assert.equal(main.hide.mock.callCount(), 1);
  first.close();
  assert.equal(windows.main, main.win);
  assert.equal(main.close.mock.callCount(), 1);
  second.close();
  assert.equal(main.close.mock.callCount(), 2);
  assert.equal(windows.main, undefined);
});

test("a refused quit keeps the main workspace recoverable and a later quit runs once", async () => {
  const windows = new WorkspaceWindows();
  const main = workspace();
  const other = workspace();
  const finish = test.mock.fn();
  windows.addMain(main.win);
  windows.addThread(other.win);
  main.close();
  other.win.once("close", (event) => {
    event.preventDefault();
    windows.cancelQuit();
  });
  windows.closeThreads(finish);
  const show = test.mock.fn();
  windows.reveal(show);
  assert.equal(show.mock.callCount(), 1);
  assert.equal(windows.threads.size, 1);
  assert.equal(finish.mock.callCount(), 0);
  windows.closeThreads(finish);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(finish.mock.callCount(), 1);
  assert.equal(windows.main, main.win);
});

test("reopening the main window cancels the deferred close and quit bypasses hiding", () => {
  const windows = new WorkspaceWindows();
  const main = workspace();
  const other = workspace();
  windows.addMain(main.win);
  windows.addThread(other.win);
  main.close();
  windows.reveal((win) => assert.equal(win, main.win));
  other.close();
  assert.equal(windows.main, main.win);
  windows.addThread(workspace().win);
  windows.quit();
  main.close();
  assert.equal(main.hide.mock.callCount(), 1);
  assert.equal(windows.main, undefined);
});
