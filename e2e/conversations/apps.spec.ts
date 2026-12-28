import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const apps = (page: Page) =>
  page.locator(".shortcuts").getByRole("button", { name: "Apps", exact: true });
async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
  const toggle = page.getByRole("switch", { name: "Apps", exact: true });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Escape");
  await apps(page).click();
}
test("a template stays a draft until published, and the two viewers see the same records", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await expect(apps(page)).toHaveCount(0);
  await enable(desktop);
  await button(desktop, "New app").click();
  await desktop.getByRole("button", { name: /^Shopping/ }).click();
  await desktop.getByLabel("App name").fill("Travel kit");
  await button(desktop, "Save draft").click();
  await expect(button(desktop, "Publish app")).toBeVisible();
  await apps(page).click();
  await expect(page.getByText("Unpublished draft")).toBeVisible();
  await button(desktop, "Publish app").click();
  await page.getByRole("button", { name: /Travel kit.*Version 1/ }).click();
  await button(page, "Add record").click();
  await page.getByLabel("Product", { exact: true }).fill("Trail mug");
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").click();
  await expect(page.getByLabel("Product", { exact: true })).toHaveValue("Trail mug");
  await page.getByRole("textbox", { name: "Store", exact: true }).fill("Summit\nNorth");
  await page.getByLabel("Price (USD)").fill("12.95");
  await page.getByLabel("Artwork").selectOption("Coffee");
  await button(page, "Save record").click();
  await expect(desktop.getByText("USD 12.95")).toBeVisible();
  await button(desktop, "Edit").click();
  await desktop.getByLabel("Product", { exact: true }).fill("New mug");
  await button(page, "Favorite").click();
  await button(desktop, "Save record").click();
  await expect(desktop.getByRole("dialog").getByRole("alert")).toContainText("Record changed");
  await expect(desktop.getByLabel("Product", { exact: true })).toHaveValue("New mug");
  await button(desktop, "Cancel").click();
  await button(desktop, "Discard changes").click();
  await expect(desktop.getByRole("dialog")).toHaveCount(0);
  await button(page, "Gallery").click();
  await expect(page.getByRole("img", { name: "Coffee" })).toBeVisible();
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Edit").click();
  await expect(page.getByRole("textbox", { name: "Store", exact: true })).toHaveValue(
    "Summit\nNorth",
  );
  await page.getByLabel("Product", { exact: true }).fill("Camp mug");
  await button(page, "Save record").click();
  await expect(desktop.getByText("Camp mug")).toBeVisible();
  await button(desktop, "Move to bin").click();
  await expect(page.getByText("No records yet")).toBeVisible();
  await button(page, "Bin").click();
  await button(page, "Restore").click();
  await expect(desktop.getByText("Camp mug")).toBeVisible();
  await workspace.close();
  const reopened = await workspace.open(peer);
  await apps(reopened).click();
  await reopened.getByRole("button", { name: /Travel kit.*Version 1/ }).click();
  await expect(reopened.getByText("Camp mug")).toBeVisible();
  await button(reopened, "Edit").click();
  await expect(reopened.getByRole("textbox", { name: "Store", exact: true })).toHaveValue(
    "Summit\nNorth",
  );
  await button(reopened, "Cancel").click();
  await expect(button(reopened, "Favorite")).toHaveAttribute("aria-pressed", "true");
});

test("a blank app supports custom fields and a narrow pane", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await apps(page).click();
  await button(page, "New app").click();
  await page.getByRole("button", { name: /^Blank/ }).click();
  await page.getByLabel("App name").fill("Garden");
  await button(page, "Add field").click();
  await page.getByLabel("Field 2", { exact: true }).fill("Seeds");
  await page.getByLabel("Type 2").selectOption("integer");
  await button(page, "Change template").click();
  await button(page, "Keep editing").click();
  await expect(page.getByLabel("App name")).toHaveValue("Garden");
  await page.keyboard.press("Escape");
  await apps(page).click();
  await button(page, "Resume setup").click();
  await expect(page.getByLabel("Field 2", { exact: true })).toHaveValue("Seeds");
  await expect(page.getByLabel("Type 2")).toHaveValue("integer");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await button(page, "All apps").click();
  await expect(button(page, "New app")).toBeVisible();
  await page.getByRole("button", { name: /Garden.*Version 1/ }).click();
  await page.setViewportSize({ width: 390, height: 780 });
  await button(page, "Add record").click();
  await page.getByRole("dialog").getByLabel("Name").fill("Basil");
  await page.getByLabel("Seeds").fill("6");
  await button(page, "Save record").click();
  await expect(page.getByText("Basil")).toBeVisible();
  await button(page, "Edit").click();
  const title = page.getByRole("dialog").getByLabel("Name");
  await title.fill("Coriander");
  await title.fill("Basil");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Basil")).toBeVisible();
  await expect(
    page.locator(".personal-apps").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).resolves.toBe(true);
});
