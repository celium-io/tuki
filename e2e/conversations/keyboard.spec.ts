import { expect } from "@playwright/test";
import { test, startAgent } from "../fixtures/scripted-workspace.ts";
test("Search restores its caller and distinguishes project messages from commands", async ({
  workspace,
  page,
}) => {
  await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-legacy" });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.focus();
  await page.keyboard.press("Control+k");
  const search = page.locator(".palette").getByRole("combobox");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(message).toBeFocused();
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("navigation", { name: "Preferences" });
  await expect(settings).toBeVisible();
  const back = page.getByRole("button", { name: /Back to/ });
  await back.focus();
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await search.fill("quartzbranch905");
  await expect(page.locator(".palette")).toContainText("No matching commands or threads");
  await page.getByRole("button", { name: "Search messages", exact: true }).click();
  await expect(page.getByRole("radio", { name: "This project" })).toBeChecked();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("quartzbranch905");
  await page.keyboard.press("Escape");
  await expect(back).toBeFocused();
});
test("Enter commits one model and restoring Browser leaves the composer focused", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-legacy" });
  await startAgent(desktop);
  const picker = page.getByRole("button", { name: /^Select model,/ });
  await expect(picker).toHaveAccessibleName(/Basic/);
  await picker.click();
  const input = page.getByPlaceholder("Search models");
  await input.fill("Plus");
  await input.press("Enter");
  await expect(picker).toHaveAccessibleName(/Plus/);
  await expect(input).toHaveCount(0);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toHaveAccessibleName(/Plus/);
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await expect(address).toBeFocused();
  await page.reload();
  await expect(address).toBeVisible();
  await expect(message).toBeFocused();
});
