import { findCommand, runCommand } from "../fixtures/desktop-window.ts";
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
  ).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Labels…" })).toBeEnabled();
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

test("automatic settling exceptions stay reversible from search", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review route");
  await input.press("Enter");
  await expect(page.getByText("Received: Review route")).toBeVisible();
  await runCommand(page, "Never settle automatically");
  await expect(await findCommand(page, "Allow automatic settling")).toBeEnabled();
  await page.reload();
  await expect(page.getByText("Received: Review route")).toBeVisible();
  await page.getByRole("button", { name: "Thread menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Settle", exact: true })).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "Allow automatic settling" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await runCommand(page, "Allow automatic settling");
  await expect(await findCommand(page, "Never settle automatically")).toBeEnabled();
});
