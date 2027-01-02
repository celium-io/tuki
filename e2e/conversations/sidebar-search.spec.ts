import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true, viewport: { width: 320, height: 700 } });

test("a button has one hint through child hover, updates and dismissal", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const button = page.getByRole("button", { name: "Open project", exact: true });
  const icon = button.locator("svg");
  const hint = page.getByRole("tooltip");
  await expect(button).toHaveAttribute("title", "Open project");
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await icon.hover();
  await expect(button).toHaveAttribute("title", "");
  await page.clock.runFor(399);
  await expect(hint).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(hint).toHaveText("Open project");
  await button.evaluate((el) => el.setAttribute("title", "Choose folder"));
  await expect(button).toHaveAttribute("title", "");
  await expect(hint).toHaveText("Choose folder");
  await icon.evaluate((el) => el.setAttribute("title", "Folder details"));
  await expect(icon).toHaveAttribute("title", "");
  await expect(hint).toHaveText("Folder details");
  await page.clock.runFor(2000);
  await expect(hint).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.clock.runFor(2000);
  await expect(hint).toHaveCount(0);
  await expect(icon).toHaveAttribute("title", "");
  await expect(button).toHaveAttribute("title", "");
  await icon.evaluate((el) => {
    const replacement = el.cloneNode(true) as Element;
    replacement.removeAttribute("title");
    el.replaceWith(replacement);
  });
  await page.mouse.move(1, 1);
  await expect(button).toHaveAttribute("title", "Choose folder");
  await expect(icon).not.toHaveAttribute("title");
  await button.evaluate((el) => el.removeAttribute("title"));
  await icon.hover();
  await page.clock.runFor(1000);
  await expect(hint).toHaveText("Open project");
  await button.evaluate((el) => (el.parentElement!.title = "Parent"));
  await expect(button).toHaveAttribute("title", "");
  await expect(hint).toHaveText("Open project");
  await button.evaluate((el) => el.setAttribute("data-tooltip", ""));
  await expect(hint).toHaveCount(0);
  await page.mouse.move(1, 1);
  await expect(button).not.toHaveAttribute("title");
  await page.clock.resume();
});

test("sidebar shortcuts match project icons and only the toggle shows a faster hint", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const shortcuts = desktop.getByRole("group", { name: "Workspace shortcuts" });
  const buttons = shortcuts.getByRole("button");
  const project = desktop.getByRole("button", { name: "Open project", exact: true });
  for (const button of [project, buttons.first(), buttons.last()]) {
    await expect(button.locator("svg")).toHaveCSS("width", "16px");
    await expect(button.locator("svg")).toHaveCSS("height", "16px");
  }
  for (const button of [buttons.first(), buttons.last()]) {
    await expect(button).toHaveCSS("width", "32px");
    await expect(button).toHaveCSS("height", "34px");
  }

  const toggle = desktop.getByRole("button", { name: "Toggle sidebar" });
  const hint = desktop.getByRole("tooltip");
  await desktop.emulateMedia({ reducedMotion: "no-preference" });
  await desktop.clock.install();
  await desktop.clock.pauseAt(new Date(Date.now() + 1000));
  await toggle.hover();
  await desktop.clock.runFor(149);
  await expect(hint).toHaveCount(0);
  await desktop.clock.runFor(1);
  await expect(hint).toHaveText("Toggle sidebar");
  await expect(hint).toHaveCSS("animation-duration", "0.1s");
  await desktop.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(toggle).not.toHaveAttribute("title");

  await buttons.first().hover();
  await desktop.clock.runFor(399);
  await expect(hint).toHaveCount(0);
  await desktop.clock.runFor(1);
  await expect(hint).toContainText("Search");
  await expect(hint).toHaveCSS("animation-name", "none");
  await desktop.emulateMedia({ reducedMotion: "reduce" });
  await toggle.focus();
  await desktop.keyboard.press("Shift+Tab");
  await desktop.keyboard.press("Tab");
  await expect(toggle).toBeFocused();
  await desktop.clock.runFor(150);
  await expect(hint).toHaveText("Toggle sidebar");
  await expect(hint).toHaveCSS("animation-name", "none");
  await desktop.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await desktop.clock.resume();
});

test("the web viewer can reassign the desktop bookmark shortcut with Enter", async ({
  workspace,
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await workspace.open(peer);
  await expect(page.getByRole("button", { name: "Bookmarks", exact: true })).toHaveCount(0);
  await page.keyboard.press("Control+Slash");
  await page.getByRole("button", { name: /Change Search threads/ }).click();
  const field = page.getByLabel("Record shortcut");
  await field.press("Control+Shift+KeyO");
  await field.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Shift+KeyO");
  await expect(page.getByRole("dialog", { name: "Commands and threads" })).toBeVisible();
});

test("Open full search follows the configured search shortcut", async ({ workspace }) => {
  const desktop = await workspace.open(peer);
  const search = desktop.getByRole("button", { name: "Search", exact: true });
  const expand = desktop.getByRole("button", { name: "Open full search", exact: true });
  const hint = desktop.getByRole("tooltip");
  const dialog = desktop.getByRole("dialog", { name: "Commands and threads" });
  const mac = process.platform === "darwin";
  await search.click();
  await expand.hover();
  await expect(hint).toHaveText("Open full search · " + (mac ? "⌘K" : "Ctrl K"));
  await desktop.getByRole("button", { name: "Close search" }).click();

  await desktop.keyboard.press("Control+Slash");
  const change = desktop.getByRole("button", { name: /Change Search threads/ });
  await change.click();
  const record = desktop.getByLabel("Record shortcut");
  await record.press("Control+Shift+KeyK");
  await record.press("Enter");
  await expect(change).toHaveText(mac ? "⇧⌘K" : "Ctrl+Shift+K");
  await desktop.getByRole("button", { name: "Close settings" }).click();
  await search.click();
  const input = desktop.getByRole("combobox", { name: "Commands and threads" });
  await input.fill("Observatory");
  await expand.hover();
  await expect(hint).toHaveText("Open full search · " + (mac ? "⇧⌘K" : "Ctrl Shift K"));
  await expect(expand).toHaveAttribute(
    "aria-keyshortcuts",
    mac ? "Meta+Shift+K" : "Control+Shift+K",
  );
  await input.press("ControlOrMeta+Shift+KeyK");
  await expect(dialog.getByRole("combobox")).toHaveValue("Observatory");
  await desktop.keyboard.press("Escape");
  await desktop.getByRole("button", { name: "Close search" }).click();

  await desktop.keyboard.press("Control+Slash");
  await desktop.getByRole("button", { name: /^Unassign Search threads/ }).click();
  await expect(change).toHaveText("Unassigned");
  await desktop.getByRole("button", { name: "Close settings" }).click();
  await search.click();
  await expand.hover();
  await expect(hint).toHaveText("Open full search");
  await expect(expand).not.toHaveAttribute("aria-keyshortcuts");
  await expand.click();
  await expect(dialog.getByRole("combobox")).toBeFocused();
});

test("only a full action name can take keyboard selection from matching threads", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  for (const title of ["New thread notes", "New thread plans"]) {
    await prompt.fill(title);
    await prompt.press("Enter");
    await expect(desktop.getByText("Received: " + title, { exact: true })).toBeVisible();
    await desktop.keyboard.press("Control+n");
    await expect(desktop.locator(".crumb strong")).toHaveText("New thread");
  }
  const search = desktop.locator(".sidebar").getByRole("button", { name: "Search", exact: true });
  const input = desktop.getByRole("combobox", { name: "Commands and threads" });
  const options = desktop.locator(".palette").getByRole("option");
  const actions = desktop.locator('[cmdk-group][data-value="Actions"]').getByRole("option");
  await search.click();
  await expect(input).toBeFocused();
  await expect(options).toHaveText([/New thread plans/, /New thread notes/]);
  for (const query of ["   ", "new", "thread", "nw thrd", "new  thread", "new thread!"]) {
    await input.fill(query);
    await expect(actions).toHaveCount(0);
  }
  await input.fill("  nEW ThReAD  ");
  await expect(actions).toHaveText([/^New thread/]);
  await input.fill("new thread");
  await expect(options).toHaveText([/^New thread/, /New thread plans/, /New thread notes/]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await desktop.getByRole("button", { name: "Open full search" }).click();
  await expect(input).toHaveValue("new thread");
  await expect(options).toHaveText([/^New thread/, /New thread plans/, /New thread notes/]);
  await input.press("ArrowRight");
  await input.press("Backspace");
  await expect(input).toHaveValue("new threa");
  await expect(options).toHaveText([/New thread plans/, /New thread notes/]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(desktop.locator(".crumb strong")).toHaveText("New thread plans");
  await desktop.keyboard.press("Control+k");
  await input.fill("new thread");
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(desktop.locator(".crumb strong")).toHaveText("New thread notes");
});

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
  for (const name of ["Home", "Workflows", "Scheduled tasks", "Contexts"]) {
    const feature = desktop.getByRole("switch", { name, exact: true });
    await feature.click();
    await expect(feature).toBeChecked();
  }
  await desktop.getByRole("button", { name: "Close settings" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Toggle sidebar" }).tap();
  const nav = page.locator(".sidebar");
  const actions = nav.getByRole("group", { name: "Workspace shortcuts" });
  const buttons = actions.getByRole("button");
  await expect(buttons.first()).toHaveAccessibleName("Search");
  await expect(buttons.last()).toHaveAccessibleName("New thread");
  await expect(buttons.first().locator("svg")).toHaveCSS("width", "16px");
  await expect(buttons.last().locator("svg")).toHaveCSS("width", "16px");
  await expect(actions.getByRole("button", { name: "Contexts" }).locator("svg")).toHaveCSS(
    "width",
    "18px",
  );
  const more = actions.getByRole("button", { name: "More workspace actions" });
  await expect(actions.getByRole("button", { name: "Contexts" })).toBeVisible();
  await expect(more).toHaveCount(0);
  await page.setViewportSize({ width: 260, height: 700 });
  await expect(more).toBeVisible();
  await more.tap();
  await expect(page.getByRole("menuitem", { name: "Contexts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(actions.getByRole("button", { name: "Home" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(buttons.last()).toBeFocused();
  const boxes = await buttons.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().toJSON()),
  );
  await expect(buttons.nth(-2)).toHaveAccessibleName("Home");
  expect(boxes[0].x).toBe(8);
  expect(boxes.at(-1)!.right).toBe(252);
  for (let i = 2; i < boxes.length; i++) expect(boxes[i].x).toBe(boxes[i - 1].right);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.top).toBe(boxes[0].top);
    expect(box.right).toBeLessThanOrEqual(260);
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
  await nav.getByRole("button", { name: "Messages", exact: true }).click();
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
