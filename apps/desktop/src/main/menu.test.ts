import assert from "node:assert/strict";
import { test } from "node:test";
import type { BaseWindow, MenuItem, MenuItemConstructorOptions } from "electron";
import { macMenu } from "./menu.ts";

const items = macMenu.flatMap(({ submenu }) => (submenu ?? []) as MenuItemConstructorOptions[]);

test("the zoom items tell the window whether a browser page has focus", () => {
  for (const [accelerator, action] of [
    ["Command+0", "zoomReset"],
    ["Command+Plus", "zoomIn"],
    ["Command+-", "zoomOut"],
  ])
    for (const focused of [true, false]) {
      const sent: unknown[] = [];
      const window = {
        webContents: {
          isFocused: () => focused,
          send: (...message: unknown[]) => sent.push(message),
        },
      };
      const item = items.find((item) => item.accelerator === accelerator);
      item!.click!({} as MenuItem, window as unknown as BaseWindow, {} as never);
      assert.deepEqual(sent, [["menu:zoom", action, !focused]]);
    }
});

test("no item closes or reloads the window with a browser tab's key", () => {
  assert.deepEqual(
    items.filter(({ role }) => /close|reload/i.test(role ?? "")),
    [{ role: "close", accelerator: "Shift+Command+W" }],
  );
});
