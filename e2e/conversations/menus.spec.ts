import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";

test.use({ hasTouch: true, viewport: { width: 390, height: 780 } });

test("touch menus expose the same thread and project actions", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Check route");
  await input.press("Enter");
  await expect(page.getByText("Received: Check route", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Toggle sidebar" }).tap();
  await page.getByRole("button", { name: "Actions for Check route" }).tap();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Settle", exact: true })).toBeEnabled();
  await expect(
    menu.getByRole("menuitem", { name: "Never settle automatically", exact: true }),
  ).toBeEnabled();
  await menu.getByRole("menuitem", { name: "Archive" }).tap();
  await page.getByRole("button", { name: "Cancel", exact: true }).tap();
  await page
    .getByRole("button", { name: /^Project actions for / })
    .first()
    .tap();
  await menu.getByRole("menuitem", { name: "Remove project" }).tap();
  await expect(page.getByRole("dialog")).toContainText("stay on disk");
  await page.getByRole("button", { name: "Cancel", exact: true }).tap();
});
