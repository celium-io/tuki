import assert from "node:assert/strict";
import { test } from "node:test";
import type { BaseWindow, MenuItem, MenuItemConstructorOptions } from "electron";
import { macMenu } from "./menu.ts";

const items = macMenu.flatMap(({ submenu }) => (submenu ?? []) as MenuItemConstructorOptions[]);

test("the zoom items change and reset the level Electron saves for the window", () => {
  const webContents = { zoomLevel: 1 };
  const zoom = (accelerator: string) => {
    const item = items.find((item) => item.accelerator === accelerator)!;
    item.click!({} as MenuItem, { webContents } as unknown as BaseWindow, {} as never);
    return webContents.zoomLevel;
  };
  assert.equal(zoom("Command+Plus"), 1.5);
  assert.equal(zoom("Command+-"), 1);
  assert.equal(zoom("Command+0"), 0);
});

test("no item claims a browser tab's key", () => {
  assert.deepEqual(
    items.filter(
      ({ role, accelerator }) =>
        /close|reload/i.test(role ?? "") || /[+](?:w|r)$/i.test(String(accelerator)),
    ),
    [{ role: "close", accelerator: "Shift+Command+W" }],
  );
});
