import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("global labels filter saved threads and survive a restart", async ({ workspace }) => {
  const page = await workspace.open(peer);
  await page.setViewportSize({ width: 1100, height: 740 });
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  for (const title of ["Review release checks", "Fix flaky build tests"]) {
    if (title.startsWith("Fix")) {
      await page.keyboard.press("Control+n");
      await expect(page.locator(".crumb strong")).toHaveText("New thread");
    }
    await prompt.fill(title);
    await prompt.press("Enter");
    await expect(page.getByText("Received: " + title, { exact: true })).toBeVisible();
  }
  await page
    .locator(".thread-name")
    .filter({ hasText: "Fix flaky build tests" })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Labels…" }).click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  const find = picker.getByRole("searchbox");
  for (const name of ["CI", "Bug"]) {
    await find.fill(name);
    await picker.getByRole("button", { name: "Create “" + name + "”" }).click();
    await expect(picker.getByRole("checkbox", { name, exact: true })).toBeChecked();
  }
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(picker.getByText("Done")).toBeVisible();
  await expect.poll(() => picker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1100, height: 740 });
  await picker.getByText("Done").click();
  const row = page.locator(".thread-name").filter({ hasText: "Fix flaky build tests" });
  await expect(row.getByRole("img", { name: "Labels: CI, Bug" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Commands and threads" });
  const results = page.locator(".palette").getByRole("option");
  await expect(input).toBeFocused();
  await expect(results).toHaveCount(2);
  await page.getByRole("button", { name: "Labels", exact: true }).click();
  const filters = page.locator(".label-filters");
  await filters.getByRole("button", { name: "CI", exact: true }).click();
  await filters.getByRole("button", { name: "Bug", exact: true }).click();
  await expect(input).toHaveValue(/label:CI +label:Bug/);
  await filters.getByText("Match all").click();
  await expect(filters.getByText("Match any")).toBeVisible();
  await filters.getByText("Clear filters").click();
  await expect(results).toHaveCount(2);
  await input.fill("label:C");
  await filters.getByRole("button", { name: "CI", exact: true }).click();
  await expect(input).toHaveValue(/label:CI/);
  await input.fill("label:CI");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("Fix flaky build tests");
  await input.fill("no:label");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("Review release checks");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await page.locator(".settings-shell").getByText("Labels", { exact: true }).first().click();
  const settings = page.locator(".label-settings");
  await expect(settings.getByText("CI", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Edit CI" }).click();
  await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Build checks");
  await settings.getByText("Save label").click();
  await expect(settings.getByText("Build checks", { exact: true })).toBeVisible();
  await workspace.close();
  const restored = await workspace.open(peer);
  await restored.keyboard.press("Control+k");
  await restored
    .getByRole("combobox", { name: "Commands and threads" })
    .fill('label:"Build checks"');
  await expect(restored.locator(".palette").getByRole("option")).toHaveText([
    /Fix flaky build tests/,
  ]);
});
