import { expect, type Page } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test("the thread menu opens a window with shared approvals and independent pinning", async ({
  desktop: { page, app, prompt, send, button },
}) => {
  await send("approval");
  await expect(button("Allow once")).toBeVisible();
  await button("Thread menu").click();
  await expect(page.getByRole("menuitem", { name: "Open in new window" })).toBeVisible();
  const opened = app.waitForEvent("window");
  await page.getByRole("menuitem", { name: "Open in new window" }).click();
  const other = await opened;
  const allow = other.getByRole("button", { name: "Allow once" });
  await expect(allow).toBeVisible();
  const menu = other.getByRole("button", { name: "Thread menu" });
  await menu.click();
  const pin = other.getByRole("menuitemcheckbox", { name: "Always on top" });
  await expect(pin).toBeEnabled();
  await pin.click();
  const win = await app.browserWindow(other);
  await expect.poll(() => win.evaluate((w) => w.isAlwaysOnTop())).toBe(true);
  expect(await (await app.browserWindow(page)).evaluate((w) => w.isAlwaysOnTop())).toBe(false);
  await menu.click();
  await expect(pin).toBeChecked();
  await pin.click();
  await expect.poll(() => win.evaluate((w) => w.isAlwaysOnTop())).toBe(false);
  await allow.click();
  await expect(button("Allow once")).toHaveCount(0);
  for (const viewer of [page, other])
    await expect(viewer.locator(".message.agent .prose")).toHaveText(["Permission: once"]);
  const box = other.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("hold command");
  await box.press("Enter");
  await expect(page.locator(".tool .spin")).toBeVisible();
  await other.locator(".composer .stop").click();
  for (const viewer of [page, other])
    await expect(viewer.locator(".tool [aria-label=cancelled]")).toBeVisible();
  await other.keyboard.press("Control+n");
  await expect(box).toHaveValue("");
  await expect(other.locator(".tool")).toHaveCount(0);
  await prompt().fill("Main draft");
  await box.fill("Window draft");
  await other.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(other.getByRole("navigation", { name: "Projects", exact: true })).toBeVisible();
  await other.keyboard.press("Escape");
  await menu.click();
  await other.getByRole("menuitem", { name: "Show main window" }).click();
  await expect(prompt()).toHaveValue("Main draft");
  await expect(box).toHaveValue("Window draft");
  for (const viewer of [page, other])
    await expect.poll(() => viewer.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
});

async function holdEdit(viewer: Page) {
  // Hold just this viewer's edit through Quit. No action is replayed.
  await viewer.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && JSON.parse(data).command?.action?.type === "setDraft") {
        WebSocket.prototype.send = send;
        Reflect.set(window, "draftHeld", true);
        window.addEventListener("release-draft", () => send.call(this, data), { once: true });
        return;
      }
      send.call(this, data);
    };
  });
}

test("a separate viewer keeps its selection across reload and closing the main workspace", async ({
  desktop: { page, app, prompt },
}) => {
  await prompt().fill("North draft");
  await expect.poll(() => page.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
  const id = await prompt().getAttribute("data-thread");
  if (!id) throw new Error("Missing thread");
  await page.keyboard.press("Control+n");
  await expect(prompt()).toHaveValue("");
  await prompt().fill("South draft");
  await expect.poll(() => page.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
  const opened = app.waitForEvent("window");
  await page.locator('.thread-line[data-active="false"] .thread-name').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new window" }).click();
  const other = await opened;
  const input = other.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toHaveValue("North draft");
  await expect(input).toHaveAttribute("data-thread", id);
  await input.fill("Updated north");
  await expect.poll(() => other.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
  await other.reload();
  await expect(input).toHaveValue("Updated north");
  await holdEdit(other);
  await input.fill("Still editing");
  await expect.poll(() => other.evaluate(() => window.tuki.remote.canReload?.())).toBe(false);
  await expect.poll(() => other.evaluate(() => Reflect.get(window, "draftHeld"))).toBe(true);
  await app.evaluate(({ dialog, app }) => {
    dialog.showMessageBoxSync = () => {
      Reflect.set(globalThis, "keptDraft", true);
      return 0;
    };
    setImmediate(() => app.quit());
  });
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "keptDraft"))).toBe(true);
  await other.evaluate(() => window.dispatchEvent(new Event("release-draft")));
  await expect.poll(() => other.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
  const main = await app.browserWindow(page);
  await main.evaluate((win) => win.close());
  await expect(input).toHaveValue("Still editing");
  await other.evaluate(() => window.tuki.windows!.showMain!());
  await expect(prompt()).toHaveValue("South draft");
  await page.reload();
  await expect(prompt()).toHaveValue("South draft");
  await holdEdit(page);
  await prompt().fill("Offline south");
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "draftHeld"))).toBe(true);
  await main.evaluate((win) => win.close());
  await app.evaluate(({ app }) => {
    Reflect.set(globalThis, "keptDraft", false);
    setImmediate(() => app.quit());
  });
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, "keptDraft"))).toBe(true);
  await expect.poll(() => other.isClosed()).toBe(true);
  await expect(prompt()).toHaveValue("Offline south");
  await page.evaluate(() => window.dispatchEvent(new Event("release-draft")));
  await expect.poll(() => page.evaluate(() => window.tuki.remote.canReload?.())).toBe(true);
  await page.reload();
  await expect(prompt()).toHaveValue("Offline south");
  await expect(page.evaluate(() => window.tuki.windows!.open(""))).rejects.toThrow();
  expect(app.windows()).toHaveLength(1);
});
