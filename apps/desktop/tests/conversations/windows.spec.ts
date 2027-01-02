import { expect, type Page } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";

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
  await page.evaluate((id) => window.tuki.windows!.open(id), id);
  const other = await opened;
  const input = other.getByRole("textbox", { name: "Message", exact: true });
  await expect(input).toHaveValue("North draft");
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
