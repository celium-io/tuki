import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test("app zoom survives reload, keeps the composer reachable and refits a live shell", async ({
  desktop: { page, app, prompt, button },
}) => {
  const percent = () =>
    app.evaluate(({ BrowserWindow }) =>
      Math.round(BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor() * 100),
    );
  const resize = (width: number) =>
    app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 720),
      width,
    );
  await prompt().fill("Check the layout");
  await prompt().press("Control+=");
  await expect.poll(percent).toBe(110);
  await page.keyboard.press("Control+-");
  await expect.poll(percent).toBe(100);
  await resize(720);
  for (const value of [80, 200]) {
    await page.keyboard.press("Control+Comma");
    await button("General").click();
    const zoom = page.getByRole("combobox", { name: "App zoom" });
    await zoom.selectOption(String(value));
    await expect.poll(percent).toBe(value);
    await expect(zoom).toHaveValue(String(value));
    if (process.platform === "darwin" || process.platform === "win32") {
      const close = button("Close settings");
      await expect
        .poll(async () => ((await close.boundingBox())!.y * value) / 100)
        .toBeGreaterThanOrEqual(40);
    }
    await expect(button("Reset zoom")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(prompt()).toBeInViewport({ ratio: 1 });
    await expect(prompt()).toHaveValue("Check the layout");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.reload();
    await expect(prompt()).toHaveValue("Check the layout");
    await expect.poll(percent).toBe(value);
    await page.keyboard.press("Control+0");
    await expect.poll(percent).toBe(100);
  }
  await resize(1480);
  await page.keyboard.press("Control+Backquote");
  const terminal = page.locator(".side-view .xterm-helper-textarea");
  await terminal.focus();
  for (const value of [80, 200, 100]) {
    await terminal.press("Control+0");
    await expect.poll(percent).toBe(100);
    for (let i = 0; i < (value === 80 ? 2 : value === 200 ? 5 : 0); i++)
      await terminal.press(value === 80 ? "Control+-" : "Control+=");
    await expect.poll(percent).toBe(value);
    await expect
      .poll(() =>
        page.locator(".side-view .xterm-screen").evaluate((screen) => {
          const viewport = screen.closest(".xterm")!.getBoundingClientRect();
          const box = screen.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.right <= viewport.right + 1 &&
            viewport.right - box.right < 36 &&
            box.bottom <= viewport.bottom + 1
          );
        }),
      )
      .toBe(true);
  }
});
