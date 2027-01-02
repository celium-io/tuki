import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("initial dialog focus never consumes the first Escape", async ({
  desktop: { page, send, threadAction },
}) => {
  await send("Garden map");
  await expect(page.getByText("Received: Garden map")).toBeVisible();
  for (const name of ["Browse agent sessions", "Archive", "Delete", "Settle"]) {
    if (name === "Browse agent sessions") await threadAction(name);
    else {
      await page.getByRole("button", { name: "Thread menu" }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    }
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.mouse.move(1, 1);
    await expect(dialog.locator("button:focus")).toHaveCount(1);
    // Wait past the tooltip delay, as a reader inspecting the dialog would.
    await page.waitForTimeout(600);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  await threadAction("Browse agent sessions");
  await expect(page.getByRole("button", { name: /External session/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Details", exact: true })).toBeFocused();
  await expect(page.getByRole("tooltip", { includeHidden: true })).toHaveText("Details");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("import replays the transcript once and resumes the right session", async ({
  desktop: { page, button, send, threadAction },
}) => {
  await send("existing");
  await expect(page.getByText("Received: existing")).toBeVisible();
  await threadAction("Browse agent sessions");
  await button("External session").click();
  await expect(page.getByText("Original question", { exact: true })).toBeVisible();
  await expect(page.getByText("Original answer", { exact: true })).toBeVisible();
  await page.reload();
  await send("identify");
  await expect(page.getByText("Session external")).toBeVisible();
  await expect(page.getByText("Original answer", { exact: true })).toHaveCount(1);
});

test("agent account and deletion are separate from local history", async ({
  desktop: { page, button, send, threadAction },
}) => {
  await threadAction("Agent account");
  await expect(page.getByText("authenticated", { exact: true })).toBeVisible();
  await expect(page.getByText("Monthly / tokens / 35% used")).toBeVisible();
  await button("Sign in via terminal").click();
  await expect(page.locator(".xterm-rows")).toContainText("ACP login terminal ready");
  await page.keyboard.type("fixture");
  await page.keyboard.press("Enter");
  await expect(page.locator(".xterm-rows")).toContainText("Test sign-in received");
  await expect(button("New terminal")).toHaveCount(0);
  await button("Close terminal panel").click();
  await button("Close").click();
  await send("local history");
  await expect(page.getByText("Received: local history")).toBeVisible();
  await threadAction("Browse agent sessions");
  await button("Details").click();
  await expect(page.getByText("saved", { exact: true })).toBeVisible();
  await button("Archive on agent").click();
  await button("Unarchive on agent").click();
  await button("Delete").click();
  await button("Permanently delete from agent").click();
  await expect(page.getByText("No sessions on this page.")).toBeVisible();
  await expect(page.getByText("saved", { exact: true })).toHaveCount(0);
  await button("Close").click();
  await threadAction("Browse agent sessions");
  await expect(page.getByText("No sessions on this page.")).toBeVisible();
  await button("Close").click();
  await expect(page.getByText("Received: local history")).toBeVisible();
});

test("session instructions are opt-in and saved before the first prompt", async ({
  desktop: { page, button, send, threadAction },
}) => {
  await threadAction("Session setup");
  await page.getByLabel("Additional instructions").fill("Test instructions");
  await button("Save session setup").click();
  await page.reload();
  await send("setup");
  await expect(page.getByText("Instructions append Test instructions")).toBeVisible();
});

test("a suggested prompt stays editable until the user sends it", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("suggest");
  await button("Tab to review Suggested next step").click();
  await expect(prompt()).toHaveValue("Suggested next step");
  await expect(page.locator(".message.user")).toHaveCount(1);
});
