import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function useMacKeyboard(page: Page) {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }),
  );
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
}

test("Mac labels name keys that work in the app and in a browser", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  for (const [viewer, newThread, newChat, newChatKeys, newTab] of [
    [desktop, "⌘N", "⇧⌘N", "Meta+Shift+N", "⌘T"],
    [page, "⌃N", "⌃⇧N", "Control+Shift+N", "⌃T"],
  ] as const) {
    await useMacKeyboard(viewer);
    await expect(viewer.locator(".shortcuts kbd")).toHaveText([newThread, "⌘K"]);

    await viewer.keyboard.press("Meta+Shift+E");
    await expect(viewer.getByRole("tab", { name: "Files" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await viewer.getByRole("button", { name: "Add tab" }).click();
    const menu = viewer.getByRole("menu");
    await expect(menu.locator("kbd")).toHaveText([newChat, "⇧⌘E", "⇧⌘G", "⇧⌘B", "⌃`"]);
    const item = (name: string) => menu.getByRole("menuitem", { name });
    await expect(item("New side chat")).toHaveAttribute("aria-keyshortcuts", newChatKeys);
    await expect(item("Files")).toHaveAttribute("aria-keyshortcuts", "Meta+Shift+E");
    await expect(item("Terminal")).toHaveAttribute("aria-keyshortcuts", "Control+`");
    await viewer.keyboard.press("Escape");

    await viewer.keyboard.press("Meta+k");
    const command = (name: string) =>
      viewer.getByRole("option").filter({ hasText: name }).locator("kbd");
    await expect(command("New browser tab")).toHaveText(newTab);
    await expect(command("Settings")).toHaveText("⌘,");
    await viewer.keyboard.press("Escape");

    await viewer.keyboard.press(viewer === desktop ? "Meta+n" : "Control+n");
    await expect(viewer.locator(".crumb strong")).toHaveText("New thread");
  }
});
