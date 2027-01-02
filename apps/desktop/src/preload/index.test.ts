import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Native } from "@tuki/client/shared/view";

let desktop: Native;
export const contextBridge = {
  exposeInMainWorld(_name: string, api: Native) {
    desktop = api;
  },
};
export const ipcRenderer = new EventEmitter();
export const zoom = {};

test("shortcut subscriptions hide the Electron event and detach independently", async (t) => {
  const hooks = registerHooks({
    resolve(spec, context, next) {
      return next(spec === "electron" || spec === "./zoom" ? import.meta.url : spec, context);
    },
  });
  Object.assign(globalThis, { window: new EventTarget() });
  t.after(() => {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, "window");
  });
  await import("./index.ts");
  const calls: unknown[][] = [];
  const handler = (...args: unknown[]) => calls.push(args);
  const first = desktop.browser.onWorkspaceShortcut!(handler);
  const second = desktop.browser.onWorkspaceShortcut!(handler);
  const send = () => ipcRenderer.emit("tuki:workspace:shortcut", {}, "send", "Enter", "Enter");
  first();
  send();
  second();
  send();
  assert.deepEqual(calls, [["send", "Enter", "Enter"]]);
});
