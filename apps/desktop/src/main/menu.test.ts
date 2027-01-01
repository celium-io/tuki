import assert from "node:assert/strict";
import { test } from "node:test";
import type { BaseWindow, MenuItem, MenuItemConstructorOptions } from "electron";
import { macMenu } from "./menu.ts";

const items = macMenu.flatMap(({ submenu }) => (submenu ?? []) as MenuItemConstructorOptions[]);

test("the Mac menu sends each zoom command once to the workspace", () => {
  const received: string[][] = [];
  const webContents = {
    send(...args: string[]) {
      received.push(args);
    },
  };
  const zoom = (accelerator: string) => {
    const item = items.find((item) => item.accelerator === accelerator)!;
    item.click!({} as MenuItem, { webContents } as unknown as BaseWindow, {} as never);
  };
  zoom("Command+Plus");
  zoom("Command+-");
  zoom("Command+0");
  assert.deepEqual(received, [
    ["tuki:zoom", "zoomIn"],
    ["tuki:zoom", "zoomOut"],
    ["tuki:zoom", "zoomReset"],
  ]);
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
