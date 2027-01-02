import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Locator } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";
import { macMenu } from "../../src/main/menu.ts";

test("the Mac menu leaves browser tab keys to the panel", async ({ desktop: { app } }) => {
  const { items, installed } = await app.evaluate(
    ({ Menu }, template) => {
      const read = (menu: Electron.Menu | null): string[] =>
        (menu?.items ?? []).flatMap(({ role, accelerator, submenu }) => [
          `${role ?? ""}: ${accelerator ?? ""}`.toLowerCase(),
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

test("Close Window and full screen keys reach the Mac menu", async ({
  desktop: { page, prompt, send },
}) => {
  await send("Garden map");
  await expect(page.getByText("Received: Garden map")).toBeVisible();
  // macOS offers a key to the menu only when the page leaves it unhandled.
  const unhandled = (
    field: Locator,
    init: { code: string; ctrlKey?: boolean; shiftKey?: boolean },
  ) =>
    field.evaluate(
      (field, init) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", { metaKey: true, bubbles: true, cancelable: true, ...init }),
        ),
      init,
    );
  const fullScreen = { code: "KeyF", ctrlKey: true };
  expect(await unhandled(prompt(), fullScreen)).toBe(true);
  expect(await unhandled(prompt(), { code: "KeyF" })).toBe(false);

  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await expect(address).toBeFocused();
  const tabs = page.locator(".panel-tab[data-page]");
  await expect(tabs).toHaveCount(1);
  expect(await unhandled(address, fullScreen)).toBe(true);
  expect(await unhandled(address, { code: "KeyW", shiftKey: true })).toBe(true);
  expect(await unhandled(address, { code: "KeyW" })).toBe(false);
  await expect(tabs).toHaveCount(0);
});

const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    "<!doctype html><title>Trail map</title><h1>River trail</h1><script>keys=[];onkeydown=e=>keys.push(e.code)</script>",
  );
});
test.afterAll(() => {
  server.close();
  server.closeAllConnections();
});

test("the panel claims its keys again after a native page passes them on", async ({
  desktop: { page, app, button, prompt },
}) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await address.fill(origin);
  await address.press("Enter");
  await expect(page.getByRole("tab", { name: "Trail map", selected: true })).toBeVisible();
  await button("Page zoom").click();
  const percent = page.locator(".bp-percent");
  const native = (action: "zoom" | "hold" | "menu" | "keys") =>
    app.evaluate(({ BrowserWindow, WebContentsView }, action) => {
      const tab = BrowserWindow.getAllWindows()[0]!.contentView.children.find((child) =>
        child.getVisible(),
      );
      if (!(tab instanceof WebContentsView)) throw new Error("Open a page first.");
      const contents = tab.webContents;
      if (action === "keys") return contents.executeJavaScript("window.keys");
      if (action === "menu") {
        contents.sendInputEvent({ type: "keyDown", keyCode: "W", modifiers: ["meta", "shift"] });
        contents.sendInputEvent({ type: "keyDown", keyCode: "F", modifiers: ["meta", "control"] });
      } else
        contents.sendInputEvent({
          type: "keyDown",
          keyCode: "=",
          modifiers: action === "hold" ? ["control", "isautorepeat"] : ["control"],
        });
    }, action);

  // The message box had focus before the page did, so it once took the second press.
  await prompt().focus();
  await native("zoom");
  await expect(percent).toHaveText("110%");
  await expect(page.locator(".tuki-browser")).toBeFocused();
  await page.keyboard.press("Control+=");
  await expect(percent).toHaveText("125%");

  // A held key changes nothing, but neither the page nor the Mac menu may act on it.
  await native("hold");
  await native("zoom");
  await expect(percent).toHaveText("150%");
  expect(await native("keys")).toEqual([]);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(1480, 800),
  );
  for (const scale of [0.8, 2, 1]) {
    await prompt().press("Control+0");
    const steps = scale === 0.8 ? 2 : scale === 2 ? 5 : 0;
    for (let i = 0; i < steps; i++) await prompt().press(scale < 1 ? "Control+-" : "Control+=");
    await expect
      .poll(async () => {
        const frame = await page.locator(".bp-frame").boundingBox();
        const native = await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]!;
          const page = window.contentView.children.find((child) => child.getVisible());
          return { bounds: page?.getBounds(), scale: window.webContents.getZoomFactor() };
        });
        if (!frame || !native.bounds || Math.abs(native.scale - scale) > 0.001) return false;
        const bounds = native.bounds;
        return (["x", "y", "width", "height"] as const).every(
          (key) => Math.abs(frame[key] * scale - bounds[key]) <= 1,
        );
      })
      .toBe(true);
    await expect(percent).toHaveText("150%");
  }
  await native("menu");
  await expect.poll(() => native("keys")).toEqual(["KeyW", "KeyF"]);
  const claimed = await address.evaluate(
    (field) =>
      !field.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Equal",
          ctrlKey: true,
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
  );
  expect(claimed).toBe(true);
  await expect(percent).toHaveText("150%");
});

test("the Mac menu keeps and clears the zoom level across a reload", async ({
  desktop: { page, app, prompt },
}) => {
  test.skip(process.platform !== "darwin", "Only a Mac has a menu bar");
  const zoom = (label: string) =>
    app.evaluate(({ BrowserWindow, Menu }, label) => {
      const view = Menu.getApplicationMenu()!.items.find((item) => item.label === "View")!;
      const item = view.submenu!.items.find((item) => item.label === label)!;
      item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
    }, label);
  const level = () =>
    app.evaluate(({ BrowserWindow }) =>
      Math.round(BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor() * 100),
    );
  for (const [label, expected] of [
    ["Zoom In", 110],
    ["Actual Size", 100],
  ] as const) {
    await zoom(label);
    await expect.poll(level).toBe(expected);
    await page.reload();
    await expect(prompt()).toBeVisible();
    expect(await level()).toBe(expected);
  }
});
