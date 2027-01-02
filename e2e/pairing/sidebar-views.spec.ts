import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true });
test("a companion applies a saved filter without gaining layout controls", async ({
  workspace,
  page: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 700 });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    const input = desktop.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("Plan the garden");
    await input.press("Enter");
    await expect(desktop.getByText("Received: Plan the garden", { exact: true })).toBeVisible();
    await button(desktop, "Saved views").click();
    const dialog = desktop.getByRole("dialog", { name: "Saved views" });
    await dialog.getByText("New view").click();
    await dialog.getByLabel("View name").fill("Pins");
    await dialog.getByLabel("Pinned only").check();
    await dialog.getByText("Save view").click();
    await expect(dialog.getByText("Pins", { exact: true })).toBeVisible();
    await dialog.getByText("Done").click();
    await button(phone, "Threads").click();
    const row = phone.locator(".phone-threads button").filter({ hasText: "Plan the garden" });
    await expect(row).toBeVisible();
    const choice = phone.getByRole("combobox", { name: "Sidebar view" });
    await choice.selectOption({ label: "Pins" });
    await expect(row).toHaveCount(0);
    await expect(button(phone, "Arrange sidebar")).toHaveCount(0);
    await expect(button(phone, "Saved views")).toHaveCount(0);
    await choice.selectOption("");
    await expect(row).toBeVisible();
  } finally {
    await close();
  }
});
