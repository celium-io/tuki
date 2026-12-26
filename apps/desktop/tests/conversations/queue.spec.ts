import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("queue editing and promotion preserve draft and approval across reload", async ({
  desktop: { page, button, prompt, send },
}) => {
  const queue = page.getByRole("region", { name: "Queued messages" });
  const messages = queue.locator(".row span");
  const row = (text: string) =>
    queue.locator(".row").filter({ has: page.getByText(text, { exact: true }) });
  await send("approval");
  await expect(button("Allow once")).toBeVisible();
  await send("last");
  await expect(messages).toHaveText(["last"]);
  await expect(prompt()).toHaveValue("");
  await send("change");
  await expect(messages).toHaveText(["last", "change"]);
  await expect(prompt()).toHaveValue("");
  await prompt().fill("keep my draft");
  await row("change").getByLabel("Edit queued prompt").click();
  const editor = queue.getByLabel("Queued message", { exact: true });
  await expect(editor).toHaveValue("change");
  await editor.fill("first");
  await button("Save edit").click();
  await expect(messages).toHaveText(["last", "first"]);
  await row("first").getByLabel("Run next").click();
  await expect(messages).toHaveText(["first", "last"]);
  await page.reload();
  await expect(messages).toHaveText(["first", "last"]);
  await expect(prompt()).toHaveValue("keep my draft");
  await button("Allow once").click();
  await expect(page.locator(".message.agent .prose")).toHaveText([
    "Permission: once",
    "Received: first",
    "Received: last",
  ]);
  await expect(queue).toHaveCount(0);
  await expect(prompt()).toHaveValue("keep my draft");
});

test("permissions, stop, queue, threads and reload", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("approval");
  await button("Allow once").click();
  await expect(page.getByText("Permission: once")).toBeVisible();
  await send("approval");
  await expect(button("Deny")).toBeVisible();
  await send("queued draft");
  await button("Stop").click();
  await expect(button("Resume queue")).toBeVisible();
  await page.reload();
  await expect(button("Resume queue")).toBeVisible();
  // Reload reattaches to the same live session.
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await expect(button("Resume queue")).toBeVisible();
  await button("Resume queue").click();
  await expect(page.getByText("Received: queued draft")).toBeVisible();
  await prompt().fill("remember this");
  await page.keyboard.press("Control+n");
  await expect(prompt()).toHaveValue("");
  await page
    .getByRole("navigation", { name: "Projects" })
    .getByText("approval", { exact: true })
    .click();
  await expect(prompt()).toHaveValue("remember this");
});
