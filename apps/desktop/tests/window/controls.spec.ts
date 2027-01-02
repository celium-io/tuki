import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("Windows header reserves native controls on the right as panels change", async ({
  desktop: { page, app, button },
}) => {
  const win = process.platform === "win32";
  await expect(page.locator("html[data-windows-titlebar]")).toHaveCount(win ? 1 : 0);
  if (!win)
    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-mac-titlebar");
      document.documentElement.setAttribute("data-windows-titlebar", "");
    });
  const clearOfControls = async (name: string) => {
    const control = button(name);
    await expect(control).toHaveCSS("app-region", "no-drag");
    // Even narrow windows keep one row clear of the caption.
    await expect
      .poll(() =>
        control.evaluate((element) => {
          const { top, right } = element.getBoundingClientRect();
          return top < 40 && right <= window.innerWidth - 138;
        }),
      )
      .toBe(true);
  };
  await expect(page.locator(".center .topbar")).toHaveCSS("app-region", "drag");
  await clearOfControls("Open thread sidebar");
  await button("Open thread sidebar").click();
  await clearOfControls("Close panel");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(914, 580),
  );
  const center = page.locator(".center .topbar");
  await expect.poll(async () => (await center.boundingBox())!.width).toBeLessThan(660);
  await expect.poll(async () => (await center.boundingBox())!.width).toBeGreaterThan(450);
  await expect(page.locator(".crumb strong")).toBeVisible();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(760, 530),
  );
  await clearOfControls("Close panel");
  await page.keyboard.press("Control+Shift+e");
  const files = page.getByRole("tab", { name: "Files" });
  await expect(files).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => files.locator("span").evaluate((el) => el.clientWidth))
    .toBeGreaterThan(20);
  await button("Tab actions").click();
  await page.getByRole("menuitem", { name: "Move to bottom" }).click();
  const bottom = page.locator('[data-dock="bottom"]');
  await expect(bottom.locator(".panel-head")).toHaveCSS("padding-right", "8px");
  await bottom.getByRole("button", { name: "Maximize tab" }).click();
  await clearOfControls("Close panel");
  await button("Restore layout").click();
  await bottom.getByRole("button", { name: "Close panel" }).click();
  await button("Close panel").click();
  await clearOfControls("Open thread sidebar");
  await expect(page.locator(".crumb strong")).toBeVisible();
  await button("Settings").click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".desk")).toBeVisible();
  await expect(page.locator("[aria-hidden=true] .desk")).toBeVisible();
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(40);
  expect(bounds.x).toBeGreaterThan(0);
  expect(bounds.x * 2 + bounds.width).toBeCloseTo(await page.evaluate(() => innerWidth), 0);
  const caption = await page.locator(".settings-shade").evaluate((el) => {
    const style = getComputedStyle(el, "::before");
    return [style.getPropertyValue("app-region"), style.height];
  });
  expect(caption).toEqual(["drag", "40px"]);
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await page.keyboard.press("Control+Equal");
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(720);
  const close = button("Close settings");
  await expect(close).toBeInViewport({ ratio: 1 });
  const field = (await search.boundingBox())!;
  expect(field.x + field.width).toBeLessThan((await close.boundingBox())!.x);
  await search.click();
  await page.keyboard.type("model");
  await expect(page.getByRole("heading", { name: "Search results" })).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await close.click();
  await expect(button("Toggle sidebar")).toBeVisible();
});

test("Settings returns focus and preserves the composer on dismissal", async ({
  desktop: { page, button, prompt },
}) => {
  await prompt().fill("Keep this draft");
  await page.keyboard.press("Control+Comma");
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await expect(search).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(button("Close settings")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(prompt()).toBeFocused();
  const settings = button("Settings");
  await settings.click();
  await expect(search).toBeVisible();
  await page.mouse.click(5, 150);
  await expect(settings).toBeFocused();
  await expect(prompt()).toHaveValue("Keep this draft");
  await settings.click();
  await button("Keyboard shortcuts").click();
  await button(/Change Toggle files/).click();
  const record = page.getByLabel("Record shortcut");
  await record.press("Control+Shift+KeyG");
  await button("Close settings").click();
  const discard = page.getByRole("dialog", { name: "Discard changes?" });
  await expect(discard).toBeVisible();
  await expect(discard.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(record).not.toHaveValue("");
  await record.press("Escape");
  await expect(record).toBeHidden();
  await button("Close settings").click();
  await expect(settings).toBeFocused();
});

test("macOS title bar leaves room for window controls across navigation changes", async ({
  desktop: { page, app, button },
}) => {
  const mac = process.platform === "darwin";
  expect(await page.locator("html[data-mac-titlebar]").count()).toBe(mac ? 1 : 0);
  if (mac) {
    const buttons = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.getWindowButtonPosition(),
    );
    expect(buttons).toEqual({ x: 14, y: 13 });
  } else {
    // Exercise the layout on other CI hosts without changing the native window.
    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-windows-titlebar");
      document.documentElement.setAttribute("data-mac-titlebar", "");
    });
  }
  const toggle = button("Toggle sidebar");
  const brand = page.locator(".brand img");
  const header = page.locator(".center .topbar");
  expect((await brand.boundingBox())!.x).toBeGreaterThanOrEqual(80);
  await expect(header).toHaveCSS("app-region", "drag");
  await expect(toggle).toHaveCSS("app-region", "no-drag");
  await toggle.click();
  await expect(brand).toBeHidden();
  expect((await toggle.boundingBox())!.x).toBeGreaterThanOrEqual(80);
  await button("Thread menu").click();
  await expect(page.getByRole("menuitem", { name: "Export Markdown" })).toBeVisible();
  await page.keyboard.press("Escape");
  await toggle.click();
  await button("Settings").click();
  const close = button("Close settings");
  await expect(close).toBeVisible();
  expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(40);
  await close.click();
  await expect(brand).toBeVisible();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(760, 530),
  );
  await button("Files").click();
  await expect(brand).toBeHidden();
  await expect(page.getByRole("tab", { name: "Files" })).toBeVisible();
  expect((await toggle.boundingBox())!.x).toBeGreaterThanOrEqual(80);
  await page.locator(".split").press("Home");
  await expect.poll(async () => (await header.boundingBox())!.width).toBeLessThanOrEqual(341);
  await expect(button("Tools")).toBeInViewport({ ratio: 1 });
  await button("Tools").click();
  await expect(page.getByRole("menuitem", { name: /Browser/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("Thread menu")).toBeInViewport({ ratio: 1 });
  for (const dock of ["right", "bottom"]) {
    if (dock === "bottom") {
      await button("Tab actions").click();
      await page.getByRole("menuitem", { name: "Move to bottom" }).click();
    }
    await button("Maximize tab").click();
    const tab = page.getByRole("tab", { name: "Files" });
    await expect.poll(async () => (await tab.boundingBox())!.x).toBeGreaterThanOrEqual(88);
    await button("Restore layout").click();
  }
});
