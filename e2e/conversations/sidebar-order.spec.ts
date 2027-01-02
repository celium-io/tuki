import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true });
test("a project moves without changing the selected folder", async ({ workspace, page: web }) => {
  const page = await workspace.open(peer);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Orchard");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(web.getByRole("button", { name: "Project actions for Orchard" })).toBeVisible();
  await page.getByRole("button", { name: "Arrange sidebar" }).click();
  const up = page.getByRole("button", { name: "Move up: Orchard" });
  await up.click();
  await expect(web.locator(".project-list .project-label").nth(1)).toContainText("Orchard");
  await expect(up).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".center .crumb span").first()).toContainText("Orchard");
});
test("reorder pinned threads by keyboard, pointer drag and touch across windows", async ({
  workspace,
  page: web,
}) => {
  const page = await workspace.open(peer);
  const titles = ["Review release checks", "Fix build tests"];
  for (const title of titles) {
    if (title === titles[1]) {
      await page.keyboard.press("Control+n");
      await expect(page.locator(".crumb strong")).toHaveText("New thread");
    }
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible();
    await prompt.fill(title);
    await prompt.press("Enter");
    await expect(page.getByText("Received: " + title, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible();
    await page.locator(".thread-name").filter({ hasText: title }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  }
  const rows = page.locator(".sidebar .thread-name");
  await expect(rows).toHaveText([/Fix build tests/, /Review release checks/]);
  await web.getByRole("button", { name: "Arrange sidebar" }).click();
  const dialog = web.getByRole("dialog", { name: "Arrange sidebar" });
  const handle = dialog.getByRole("button", { name: "Move Review release checks", exact: true });
  await handle.press("ArrowUp");
  await expect(rows.first()).toContainText(titles[0]!);
  await expect(handle).toBeFocused();
  await handle.dragTo(dialog.getByText(titles[1]!, { exact: true }));
  await expect(rows.first()).toContainText(titles[1]!);
  await dialog.getByRole("button", { name: "Move up: Review release checks" }).tap();
  await expect(rows.first()).toContainText(titles[0]!);
  await dialog.getByText("Done").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("More activity");
  await input.press("Enter");
  await expect(page.getByText("Received: More activity", { exact: true })).toBeVisible();
  await expect(rows.first()).toContainText(titles[0]!);
  await web.reload();
  await expect(web.locator(".sidebar .thread-name").first()).toContainText(titles[0]!);
});
