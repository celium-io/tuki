import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";
import { macMenu } from "../../src/main/menu.ts";

test("the Mac menu leaves browser tab keys to the panel", async ({ desktop: { app } }) => {
  const { items, installed } = await app.evaluate(
    ({ Menu }, template) => {
      const read = (menu: Electron.Menu | null): string[] =>
        (menu?.items ?? []).flatMap(({ role, accelerator, submenu }) => [
          ...(role ? [`${role}: ${accelerator ?? ""}`.toLowerCase()] : []),
          ...read(submenu ?? null),
        ]);
      return {
        items: read(Menu.buildFromTemplate(template)),
        installed: read(Menu.getApplicationMenu()),
      };
    },
    JSON.parse(JSON.stringify(macMenu)) as typeof macMenu,
  );
  expect(installed).toEqual(process.platform === "darwin" ? items : []);
  // An unhandled ⌘W once closed the whole window.
  const closing = items.filter((item) => /[+](w|r)$/.test(item));
  expect(closing).toEqual(["close: shift+command+w"]);
  for (const role of ["quit", "undo", "cut", "copy", "paste", "selectall", "minimize"])
    expect(
      items.some((item) => item.startsWith(role + ": ")),
      role,
    ).toBe(true);
});

test("only the plain close key belongs to browser tabs", async ({ desktop: { page } }) => {
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await expect(address).toBeFocused();
  // macOS offers a key to the menu only when the page leaves it unhandled.
  const unhandled = (shiftKey: boolean) =>
    address.evaluate(
      (field, shiftKey) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "KeyW",
            metaKey: true,
            shiftKey,
            bubbles: true,
            cancelable: true,
          }),
        ),
      shiftKey,
    );
  const tabs = page.locator(".bp-tab");
  await expect(tabs).toHaveCount(1);
  expect(await unhandled(true)).toBe(true);
  expect(await unhandled(false)).toBe(false);
  await expect(tabs).toHaveCount(0);
});

const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end("<!doctype html><title>Trail map</title><h1>River trail</h1>");
});
test.afterAll(() => {
  server.close();
  server.closeAllConnections();
});

test("menu zoom changes the page while the Browser panel has focus", async ({
  desktop: { page, app, button, prompt },
}) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const zoom = (action: string, pageFocused = false) =>
    app.evaluate(
      ({ BrowserWindow }, message) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send("menu:zoom", ...message),
      [action, pageFocused] as const,
    );
  const tuki = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.getZoomLevel(),
    );
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await address.fill(origin);
  await address.press("Enter");
  await expect(button("Trail map")).toBeVisible();
  await button("Page zoom").click();
  const percent = page.locator(".bp-percent");
  await address.focus();
  await zoom("zoomIn");
  await expect(percent).toHaveText("110%");
  await zoom("zoomReset");
  await expect(percent).toHaveText("100%");
  expect(await tuki()).toBe(0);

  await prompt().focus();
  await zoom("zoomOut", true);
  await expect(percent).toHaveText("90%");
  expect(await tuki()).toBe(0);
  await zoom("zoomIn");
  await expect.poll(tuki).toBe(0.5);
  await expect(percent).toHaveText("90%");
  await zoom("zoomReset");
  await expect.poll(tuki).toBe(0);
});
