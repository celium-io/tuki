import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("Escape leaves Inbox without stopping the turn and still stops from Message", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  for (const page of [desktop, web]) {
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    // A prompt sent before the previous turn ends waits in the paused queue.
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await message.fill("approval");
    await message.press("Enter");
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect(allow).toBeVisible();
    const inbox = page.locator(".inbox-toggle");
    await inbox.click();
    await expect(inbox).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(inbox).toHaveAttribute("aria-pressed", "false");
    await expect(allow).toBeVisible();
    await inbox.press("Escape");
    await expect(allow).toBeVisible();
    await message.press("Escape");
    await expect(allow).toHaveCount(0);
    await expect(page.locator(".message.agent").last()).toContainText("Permission cancelled");
  }
});

test("a project row fits its sidebar and the time advances while idle", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await web.clock.install();
  await web.reload();
  await expect(web.locator(".sidebar time")).toBeVisible();
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Current working folder question");
  await message.press("Enter");
  for (const page of [desktop, web]) {
    await expect(page.locator(".message.agent").last()).toContainText("Received:");
    const list = page.locator(".project-list").first();
    await expect(list.locator("time")).toHaveText("now");
    expect.soft(await list.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  }
  await web.clock.fastForward(8 * 60_000 + 10_000);
  await expect(web.locator(".sidebar time")).toHaveText("8m");
});

test("a live reply supersedes an older agent timestamp after reopening", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("capabilities.ts", { TUKI_TEST_PROVIDER_ACP: "v1" });
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("rich");
  await message.press("Enter");
  const reply = web.locator("details.agent-detail");
  await reply.getByText("Agent message", { exact: true }).click();
  await expect(reply.getByText("Check", { exact: true })).toBeVisible();
  await expect(reply.getByText("writer → editor")).toBeHidden();
  await reply.getByText("Message details").click();
  await expect(reply.getByText("writer → editor")).toBeVisible();
  await expect(desktop.locator(".sidebar time")).toHaveText("now");
  // A running thread also shows "now". End the turn so the saved time is what reopens.
  await expect(desktop.getByRole("button", { name: "Send message" })).toBeVisible();
  await workspace.close();
  await workspace.open("capabilities.ts", { TUKI_TEST_PROVIDER_ACP: "v1" });
  await expect(web.locator(".sidebar time")).toHaveText("now");
});

test("the current sidebar row stays marked independently of keyboard focus", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare release notes");
  await input.press("Enter");
  await expect(page.getByText("Received: Prepare release notes", { exact: true })).toBeVisible();
  // A single-row disclosure clips any focus outline painted outside the button.
  await page.emulateMedia({ colorScheme: "dark", forcedColors: "active" });
  await page.keyboard.press("Tab");
  const only = page.locator(".thread-name");
  await only.focus();
  await expect(only).toHaveCSS("outline-offset", "-2px");
  await expect(only).toHaveCSS("outline-width", "2px");
  await page
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(page.locator(".crumb strong")).toHaveText("New thread");
  await input.fill("Review orchard map");
  await input.press("Enter");
  await expect(page.getByText("Received: Review orchard map", { exact: true })).toBeVisible();
  const rows = page.locator(".thread-line");
  await expect(rows).toHaveCount(2);
  const other = rows.filter({ hasText: "Prepare release notes" });
  const selected = rows.filter({ has: page.locator('[aria-current="page"]') });
  await expect(selected).toHaveCount(1);
  await expect(selected).not.toContainText("Prepare release notes");
  await page.keyboard.press("Tab");
  await other.locator(".thread-name").focus();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, forcedColors: "active" });
    await expect(other.locator(".thread-name")).toBeFocused();
    await expect(other.locator(".thread-name")).toHaveCSS("outline-style", "solid");
    const marker = (row: typeof rows) =>
      row.evaluate((el) => {
        const style = getComputedStyle(el, "::before");
        return [style.content, style.borderInlineStartStyle, style.borderInlineStartWidth];
      });
    expect(await marker(selected)).toEqual(['""', "solid", "3px"]);
    expect((await marker(other))[0]).toBe("none");
    await page.emulateMedia({ colorScheme, forcedColors: "none" });
    expect((await marker(selected))[0]).toBe("none");
  }
  await page.keyboard.press("Enter");
  await expect(selected).toContainText("Prepare release notes");
});
