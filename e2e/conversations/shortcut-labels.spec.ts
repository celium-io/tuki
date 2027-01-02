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
  // Leave a saved thread, so its title proves that the shortcut opened another one.
  const title = "Plan route";
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill(title);
  await message.press("Enter");
  await expect(desktop.locator(".message.agent").last()).toContainText("Received: " + title);
  for (const [viewer, newThread, newChat, newTab, control] of [
    [desktop, "⌘N", "⇧⌘N", "⌘T", "Meta"],
    [page, "⌃N", "⌃⇧N", "⌃T", "Control"],
  ] as const) {
    await useMacKeyboard(viewer);
    const keys = viewer.keyboard;
    const heading = viewer.locator(".crumb strong");
    const tab = (name: string) => viewer.getByRole("tab", { name, selected: true });
    const actions = viewer.locator(".shortcuts");
    await expect(actions.getByRole("button", { name: "New thread" })).toHaveAttribute(
      "data-tooltip",
      "New thread · " + newThread,
    );
    await expect(actions.getByRole("button", { name: "Search" })).toHaveAttribute(
      "data-tooltip",
      "Search · Full search ⌘K",
    );

    await expect(heading).toHaveText(title);
    await keys.press(control + "+n");
    await expect(heading).toHaveText("New thread");

    await keys.down("Control");
    await keys.press("Tab");
    const recent = viewer.getByRole("status", { name: "Recent threads" });
    await expect(recent).toContainText(title);
    await expect(recent).toContainText("Release ⌃ to open");
    await keys.up("Control");
    await expect(heading).toHaveText(title);

    await keys.press("Meta+Shift+E");
    await expect(tab("Files")).toBeVisible();
    await viewer.getByRole("button", { name: "Add tab" }).click();
    const menu = viewer.getByRole("menu");
    await expect(menu.locator("kbd")).toHaveText([newChat, "⇧⌘E", "⇧⌘G", newTab, "⌃`"]);
    // The usual label font draws ⌃ and ` only a few pixels wide.
    await expect(menu.locator("kbd").last()).toHaveCSS("font-size", "12px");
    await expect(menu.locator("kbd span")).toHaveText("`");
    const item = (name: string) => menu.getByRole("menuitem", { name });
    await expect(item("New side chat")).toHaveAttribute("aria-keyshortcuts", control + "+Shift+N");
    await expect(item("Files")).toHaveAttribute("aria-keyshortcuts", "Meta+Shift+E");
    await expect(item("Terminal")).toHaveAttribute("aria-keyshortcuts", "Control+`");
    await keys.press("Escape");

    await keys.press("Meta+k");
    const command = (name: string) =>
      viewer.getByRole("option").filter({ hasText: name }).locator("kbd");
    const search = viewer.getByRole("combobox", { name: "Commands and threads" });
    await search.fill("New browser tab");
    await expect(command("New browser tab")).toHaveText(newTab);
    await search.fill("Settings");
    await expect(command("Settings")).toHaveText("⌘,");
    await keys.press("Escape");

    await keys.press(control + "+t");
    await expect(tab("New page")).toBeVisible();
    await keys.press(control + "+Shift+N");
    await expect(tab("Side chat")).toBeVisible();
    await keys.press("Control+Backquote");
    await expect(tab("Terminal")).toBeVisible();
  }
});
