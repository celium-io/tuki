import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { before, test } from "node:test";
import type { BrowserWindow } from "electron";

export const powerMonitor = new EventEmitter();
export const app = Object.assign(new EventEmitter(), { quit: test.mock.fn() });
type Item = { label: string; click(): void };
let items: Item[];
export const Menu = { buildFromTemplate: (template: Item[]) => (items = template) };
const trays = new Set<Tray>();
export class Tray extends EventEmitter {
  menu?: Item[];
  constructor() {
    super();
    trays.add(this);
  }
  setToolTip() {}
  setContextMenu(menu: Item[]) {
    this.menu = menu;
  }
  destroy() {
    trays.delete(this);
  }
}

let installPhoneTray: typeof import("./phone-tray.ts").installPhoneTray;
before(async () => {
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec === "electron") return { url: import.meta.url, shortCircuit: true };
      return next(spec, context);
    },
  });
  try {
    ({ installPhoneTray } = await import("./phone-tray.ts"));
  } finally {
    hooks.deregister();
  }
});

for (const background of [false, true]) {
  test(`phone host close and reopen with background=${background}`, (t) => {
    const calls: string[] = [];
    const win = Object.assign(new EventEmitter(), {
      hide: () => calls.push("hide"),
      isMinimized: () => true,
      restore: () => calls.push("restore"),
      show: () => calls.push("show"),
      focus: () => calls.push("focus"),
      isDestroyed: () => false,
      isVisible: () => false,
    });
    let quitting = true;
    const remove = installPhoneTray(
      win as unknown as BrowserWindow,
      "icon",
      background,
      () => quitting,
    );
    t.after(remove);
    win.emit("close", { preventDefault: () => calls.push("cancel") });
    assert.equal(calls.length, 0);
    quitting = false;
    win.emit("close", { preventDefault: () => calls.push("cancel") });
    assert.deepEqual(calls, ["cancel", "hide"]);
    assert.equal(trays.size, background ? 0 : 1);
    const [tray] = trays;
    if (!background) assert.equal(tray?.menu, items);
    const expected = background ? [] : ["restore", "show", "focus"];
    for (const open of [
      () => items.find((item) => item.label === "Open")!.click(),
      () => app.emit("activate"),
      () => tray?.emit("click"),
    ]) {
      calls.length = 0;
      open();
      assert.deepEqual(calls, expected);
    }
    const quits = app.quit.mock.callCount();
    items.find((item) => item.label === "Quit")!.click();
    assert.equal(app.quit.mock.callCount(), quits + 1);
  });
}
