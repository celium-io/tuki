import { once } from "node:events";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test("a saved swap follows focus from the message box to a shell and a native tab", async ({
  desktop: { page, app, prompt, button },
}) => {
  await prompt().fill("Keep this draft");
  await page.keyboard.press("Control+Comma");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("model");
  await page.keyboard.press("Control+Slash");
  await expect(page.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search settings" }).fill("model");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands and threads" }).fill("Keyboard shortcuts");
  await page.getByRole("option", { name: /Keyboard shortcuts/ }).click();
  await expect(page.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search keyboard shortcuts" });
  await search.fill("ctrl shift e");
  await button(/Change Toggle files/).click();
  const capture = page.getByLabel("Record shortcut");
  await capture.press("Control+c");
  await expect(page.getByRole("alert")).toContainText("Copy or interrupt");
  await capture.press("Control+Shift+KeyG");
  await expect(page.getByRole("status").filter({ hasText: "Review changes" })).toBeVisible();
  await button("Swap").click();
  await expect(search).toBeFocused();
  await expect(button(/Change Review changes/)).toBeVisible();
  await expect(button(/Change Toggle files/)).toHaveCount(0);
  await search.clear();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(prompt()).toHaveValue("Keep this draft");
  const fixture = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(
      "<title>Trail guide</title><input autofocus><script>keys=[];onkeydown=e=>keys.push(e.code)</script>",
    );
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  try {
    const address = fixture.address();
    if (!address || typeof address === "string") throw Error("Expected a local port");
    await page.keyboard.press("Control+t");
    const field = page.getByLabel("Browser address");
    await field.fill("http://127.0.0.1:" + address.port);
    await field.press("Enter");
    const guide = page.getByRole("tab", { name: "Trail guide", exact: true });
    await expect(guide).toHaveAttribute("aria-selected", "true");
    for (const [code, tab] of [
      ["E", "Changes"],
      ["G", "Files"],
    ] as const) {
      await prompt().press("Control+Shift+Key" + code);
      const selected = page.getByRole("tab", { name: tab, exact: true });
      await expect(selected).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Control+Backquote");
      await page.locator(".side-view .xterm-helper-textarea").press("Control+Shift+Key" + code);
      await expect(selected).toHaveAttribute("aria-selected", "true");
      await guide.click();
      await expect(page.locator(".bp-frame")).toBeVisible();
      await app.evaluate(({ BrowserWindow, WebContentsView }, keyCode) => {
        const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
          c.getVisible(),
        );
        if (!(view instanceof WebContentsView)) throw Error("Expected a native page");
        view.webContents.focus();
        view.webContents.sendInputEvent({
          type: "keyDown",
          keyCode,
          modifiers: ["control", "shift"],
        });
      }, code);
      await expect(selected).toHaveAttribute("aria-selected", "true");
      await expect(prompt()).toHaveValue("Keep this draft");
    }
    await page.keyboard.press("Control+Slash");
    await button("Unassign Toggle files").click();
    await expect(button(/Change Toggle files/)).toHaveText("Unassigned");
    await button("Reset all").click();
    await button("Restore defaults").click();
    await expect(button("Reset Toggle files")).toBeDisabled();
    await page.keyboard.press("Escape");
    const files = page.getByRole("tab", { name: "Files", exact: true });
    await expect(files).toHaveAttribute("aria-selected", "true");
    await prompt().press("Control+Shift+KeyE");
    await expect(files).toBeHidden();
    await prompt().press("Control+Shift+KeyE");
    await expect(page.getByRole("tab", { name: "Files", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
});

test("numbered shortcuts use the visible sidebar order", async ({
  desktop: { page, app, prompt, button },
}) => {
  await prompt().fill("First draft");
  await button("New thread in No Project").click();
  await expect(page.locator(".crumb")).toContainText("No Project");
  await prompt().fill("Second draft");
  const rows = page.locator(".sidebar .thread-line > .thread-name");
  await expect(rows).toHaveCount(2);
  for (const index of [1, 0]) {
    await prompt().press("Control+Digit" + (index + 1));
    await expect(rows.nth(index)).toHaveAttribute("aria-current", "page");
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(940, 740));
  await page.keyboard.press("Control+Shift+e");
  await expect(page.getByRole("tab", { name: "Files", exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.keyboard.press("Control+Digit2");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1240, 760));
  await expect(rows.nth(1)).toBeVisible();
  await expect(rows.first()).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Maximize tab" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toBeHidden();
  await page.keyboard.press("Control+Digit2");
  await page.getByRole("button", { name: "Restore layout" }).click();
  await expect(rows.first()).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Control+Digit2");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "page");
});
