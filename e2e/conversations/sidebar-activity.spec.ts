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
