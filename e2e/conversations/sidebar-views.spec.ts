import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("a saved view follows pins while selection stays in one window", async ({
  workspace,
  page: web,
}) => {
  const page = await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review release checks");
  await input.press("Enter");
  await expect(page.getByText("Received: Review release checks", { exact: true })).toBeVisible();
  const manage = page.getByRole("button", { name: "Saved views", exact: true });
  await manage.click();
  const dialog = page.getByRole("dialog", { name: "Saved views" });
  await dialog.getByText("New view").click();
  await dialog.getByLabel("View name").fill("Release pins");
  await dialog.getByLabel("Pinned only").check();
  await dialog.getByText("Save view").click();
  await dialog.getByRole("button", { name: "Release pins", exact: true }).click();
  await expect(page.getByText("No matching threads")).toBeVisible();
  const chooser = web.getByRole("combobox", { name: "Sidebar view" });
  await expect(chooser).toHaveValue("");
  const row = web.locator(".thread-name").filter({ hasText: "Review release checks" });
  await row.click({ button: "right" });
  await web.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(page.locator(".sidebar .thread-name")).toContainText("Review release checks");
  await expect(chooser).toHaveValue("");
  await manage.click();
  await dialog.getByRole("button", { name: "Edit Release pins" }).click();
  await dialog.getByText("Delete view").click();
  await dialog.getByText("Done").click();
  await expect(page.getByText(/View unavailable. Choose/)).toBeVisible();
  await page.getByRole("combobox", { name: "Sidebar view" }).selectOption("");
  await expect(page.locator(".sidebar .thread-name")).toContainText("Review release checks");
});
