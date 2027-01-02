import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test("native page menus validate the link and never launch a stale target", async ({
  desktop: { app, page },
}) => {
  await using site = createServer((_, res) => res.end("<title>Garden paths</title>"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const address = site.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  await page.keyboard.press("Control+t");
  const bar = page.getByLabel("Browser address");
  await bar.fill("http://127.0.0.1:" + address.port);
  await bar.press("Enter");
  await expect(page.getByRole("tab", { name: "Garden paths", exact: true })).toBeVisible();
  const result = await app.evaluate(({ Menu, BrowserWindow, WebContentsView, shell }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const view = win.contentView.children.find((child) => child.getVisible());
    if (!(view instanceof WebContentsView)) throw new Error("Missing browser guest");
    const guest = view.webContents;
    const menus: Electron.Menu[] = [];
    const opened: string[] = [];
    const popup = Menu.prototype.popup;
    const external = shell.openExternal;
    try {
      Menu.prototype.popup = function () {
        menus.push(this);
      };
      shell.openExternal = async (url) => {
        opened.push(url);
      };
      const show = (linkURL: string, srcURL = "") =>
        guest.emit(
          "context-menu",
          { preventDefault() {} },
          { linkURL, mediaType: "image", srcURL },
        );
      show("file:///demo");
      show("https://example.org/first");
      show("https://example.org/second", "https://example.org/garden.png");
      for (const menu of menus)
        menu.items
          .find((i) => i.label === "Open link externally")!
          .click(undefined, win, {} as Electron.KeyboardEvent);
      return { menus: menus.map((menu) => menu.items.map((i) => i.label)), opened };
    } finally {
      Menu.prototype.popup = popup;
      shell.openExternal = external;
    }
  });
  expect(result).toEqual({
    menus: [
      ["Copy link", "Open link externally"],
      ["Copy link", "Open link externally", "Open picture externally"],
    ],
    opened: ["https://example.org/second"],
  });
});
