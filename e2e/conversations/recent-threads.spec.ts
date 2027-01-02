import { expect, type Page } from "@playwright/test";
import { writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const current = (page: Page) => page.locator(".crumb strong");

test("preview visits without following activity, reading or replacing drafts", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await page.keyboard.press("Control+,");
  await page
    .getByRole("group", { name: "Streaming mode" })
    .getByRole("button", { name: "Tokens" })
    .click();
  await page.keyboard.press("Escape");
  const draft = message(desktop);
  const keys = desktop.keyboard;
  const preview = desktop.getByRole("status", { name: "Recent threads" });
  const hold = join(workspace.dir, ".hold-body");
  await writeFile(hold, "");
  const finish = join(workspace.dir, ".hold-code");
  await writeFile(finish, "");
  await message(page).fill("Stream a sample function");
  await message(page).press("Enter");
  await expect(page.locator(".message.agent").last()).toContainText("function example");
  for (const name of ["Plan route", "Check bridges"]) {
    await desktop.getByRole("button", { name: "New thread in No Project" }).click();
    await expect(current(desktop)).toHaveText("New thread");
    await draft.fill(name);
    await draft.press("Enter");
    await expect(desktop.locator(".message.agent").last()).toContainText("Received: " + name);
    await draft.fill("Draft for " + name);
  }
  await unlink(hold);
  await expect(page.locator(".message.agent").last()).toContainText("part0");
  await keys.down("Control");
  await keys.press("Tab");
  await expect(preview).toContainText("Plan route");
  await keys.press("Tab");
  await expect(preview).toContainText("Stream a sample function");
  await keys.press("Shift+Tab");
  await expect(preview).toContainText("Plan route");
  await expect(draft).toHaveValue("Draft for Check bridges");
  await keys.press("Escape");
  await keys.up("Control");
  await expect(preview).toBeEmpty();
  await unlink(finish);
  await expect(page.locator(".message.agent").last()).toContainText("Finished streaming");
  await expect(draft).toBeFocused();
  for (const name of ["Plan route", "Check bridges"]) {
    await keys.press("Control+Tab");
    await expect(current(desktop)).toHaveText(name);
    await expect(draft).toHaveValue("Draft for " + name);
    await expect(draft).toBeFocused();
  }
  await expect(current(page)).toHaveText("Stream a sample function");
  await desktop.locator(".thread-name").filter({ hasText: "Plan route" }).hover();
  await desktop.getByRole("button", { name: "Actions for Plan route" }).click();
  await desktop.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const archive = desktop.getByRole("dialog", { name: "Archive this thread?" });
  await expect(archive).toContainText("Plan route");
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(desktop.locator(".thread-name").filter({ hasText: "Plan route" })).toBeHidden();
  await keys.press("Control+k");
  await desktop.getByRole("combobox").fill("Previous thread");
  await desktop.getByRole("option", { name: /Previous thread/ }).click();
  await expect(current(desktop)).toHaveText("Stream a sample function");
  await desktop.getByRole("button", { name: "Thread menu" }).click();
  await desktop.getByRole("menuitem", { name: "Previous thread" }).click();
  await expect(draft).toHaveValue("Draft for Check bridges");
  const tabs = desktop.locator(".panel-tab[data-page]");
  for (const count of [1, 2, 3]) {
    await keys.press("Control+t");
    await expect(tabs).toHaveCount(count);
    await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  }
  const address = desktop.getByLabel("Browser address");
  await tabs.last().click();
  await keys.press("Control+Tab");
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(tabs.first()).toBeFocused();
  await keys.press("Control+l");
  await expect(address).toBeFocused();
  await address.press("Control+Shift+Tab");
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  await expect(current(desktop)).toHaveText("Check bridges");
});
