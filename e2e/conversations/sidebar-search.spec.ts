import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true, viewport: { width: 320, height: 700 } });

test("sidebar search keeps the query and message scope through full search", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Review release notes");
  await prompt.press("Enter");
  await expect(page.getByText("Received: Review release notes", { exact: true })).toBeVisible();
  const nav = desktop.locator(".sidebar");
  const search = nav.getByRole("button", { name: "Search", exact: true });
  const input = nav.getByRole("combobox", { name: "Commands and threads" });
  const dialog = desktop.getByRole("dialog", { name: "Commands and threads" });
  await desktop.emulateMedia({ reducedMotion: "no-preference" });
  await search.focus();
  await search.press("Enter");
  await expect(input).toBeFocused();
  await expect(nav.locator(".sidebar-field")).toHaveCSS("animation-name", "reveal-search");
  await expect(dialog).toHaveCount(0);
  await expect(nav.getByRole("navigation", { name: "Projects" })).toBeHidden();
  await input.fill("no-such-phrase-39477");
  await expect(nav.getByRole("status")).toHaveText("No matching commands or threads");
  const moreMessages = nav.getByRole("button", { name: "Search messages" });
  await moreMessages.press("Control+k");
  await expect(dialog.getByRole("combobox")).toHaveValue("no-such-phrase-39477");
  await desktop.keyboard.press("Escape");
  await moreMessages.press("Escape");
  await expect(search).toBeFocused();
  await search.click();
  await input.fill("no-such-phrase-39477");
  await moreMessages.press("Enter");
  await expect(nav.getByRole("status")).toHaveText("No matching messages");
  await nav.getByRole("button", { name: "Clear search" }).press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await nav.getByRole("radio", { name: "All projects" }).check();
  await input.fill("Received: Review");
  await expect(nav.getByRole("option")).toContainText("Received: Review release notes");
  const scope = nav.getByRole("radio", { name: "All projects" });
  await scope.press("Enter");
  await expect(scope).toBeFocused();
  await expect(nav.getByRole("option")).toContainText("Received: Review release notes");
  await nav.getByRole("button", { name: "Open full search" }).press("Enter");
  const full = dialog.getByRole("combobox");
  await expect(full).toBeFocused();
  await expect(full).toHaveValue("Received: Review");
  await expect(dialog.getByRole("radio", { name: "All projects" })).toBeChecked();
  await full.fill("release");
  await full.press("Escape");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("release");
  await expect(nav.getByRole("radio", { name: "All projects" })).toBeChecked();
  await nav.getByRole("button", { name: "Quick" }).click();
  await expect(nav.getByRole("option", { name: /Review release notes/ })).toBeVisible();
  await input.press("Control+k");
  await expect(full).toHaveValue("release");
  await dialog.getByRole("button", { name: "Close", exact: true }).press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("release");
  await input.press("Escape");
  await expect(search).toBeFocused();
  await expect(nav.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await prompt.focus();
  await desktop.keyboard.press("Control+k");
  await expect(full).toBeFocused();
  await expect(full).toHaveValue("");
  await full.press("Escape");
  await expect(prompt).toBeFocused();
  await search.click();
  await input.fill("New thread");
  await input.press("Enter");
  await expect(desktop.locator(".crumb strong")).toHaveText("New thread");
  await expect(search).toBeVisible();
  await search.click();
  await input.fill("release");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(desktop.locator(".crumb strong")).toHaveText("Review release notes");
});

test("touch search and overflow keep actions reachable at the available width", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Lab", exact: true }).click();
  for (const name of ["Home", "Apps", "Workflows", "Scheduled tasks", "Contexts"]) {
    const feature = desktop.getByRole("switch", { name, exact: true });
    await feature.click();
    await expect(feature).toBeChecked();
  }
  await desktop.getByRole("button", { name: /^Back to chat/ }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Toggle sidebar" }).tap();
  const nav = page.locator(".sidebar");
  const actions = nav.getByRole("group", { name: "Workspace shortcuts" });
  const buttons = actions.getByRole("button");
  await expect(buttons.first()).toHaveAccessibleName("Search");
  await expect(buttons.last()).toHaveAccessibleName("New thread");
  const more = actions.getByRole("button", { name: "More workspace actions" });
  await more.tap();
  await expect(page.getByRole("menuitem", { name: "Contexts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  const boxes = await buttons.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().toJSON()),
  );
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.top).toBe(boxes[0].top);
    expect(box.right).toBeLessThanOrEqual(320);
  }
  await buttons.first().tap();
  const input = nav.getByRole("combobox", { name: "Commands and threads" });
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS("font-size", "16px");
  await expect(nav.locator(".sidebar-field")).toHaveCSS("animation-name", "none");
  await input.fill("settings");
  await expect(nav.getByRole("option", { name: /^Settings/ })).toBeVisible();
  expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await nav.getByRole("button", { name: "Close search" }).tap();
  await expect(buttons.first()).toBeFocused();
  await more.tap();
  await page.getByRole("menuitem", { name: "Contexts" }).tap();
  await expect(page.getByRole("region", { name: "Contexts" })).toBeVisible();
});

test("a narrower window keeps full search open when the sidebar disappears", async ({
  workspace,
  page,
}) => {
  await page.setViewportSize({ width: 1150, height: 700 });
  await workspace.open(peer);
  const nav = page.locator(".sidebar");
  await nav.getByRole("button", { name: "Search", exact: true }).click();
  await nav.getByRole("button", { name: "Messages" }).click();
  await nav.getByRole("radio", { name: "Archived" }).check();
  await nav.getByRole("combobox", { name: "Commands and threads" }).fill("release notes");
  await nav.getByRole("button", { name: "Open full search" }).click();
  const dialog = page.getByRole("dialog", { name: "Commands and threads" });
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(nav).toHaveCount(0);
  await expect(dialog.getByRole("combobox")).toHaveValue("release notes");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await expect(dialog.getByRole("radio", { name: "Archived" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
});
