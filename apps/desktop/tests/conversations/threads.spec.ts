import { openThreadActions, test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("rename, pin, archive, restore and delete a thread without losing a second draft", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("Discuss theme");
  await expect(page.getByText("Received: Discuss theme")).toBeVisible();
  const action = async (title: string, name: string, group = "Projects") => {
    await openThreadActions(page, title, group);
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await action("Discuss theme", "Rename");
  await page.getByRole("textbox", { name: "Thread title" }).fill("Theme choices");
  await button("Save").click();
  await action("Theme choices", "Pin");
  await page.keyboard.press("Control+n");
  await expect(page.locator(".center .crumb strong")).toHaveText("New thread");
  await prompt().fill("Keep this draft");
  await action("Theme choices", "Archive");
  await button("Archive").click();
  await expect(button("Archived")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Theme choices", { exact: true })).toHaveCount(0);
  await button("Archived").click();
  await expect(button("Archived")).toHaveAttribute("aria-expanded", "true");
  const body = page
    .locator(".archive-toggle")
    .filter({ hasText: "Archived" })
    .locator("+ .disclosure-body");
  await expect(body).toHaveCSS("transition-duration", "0.16s");
  await button("Archived").click();
  await button("Archived").click();
  await expect(page.getByRole("navigation", { name: "Archived" })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(body).toHaveCSS("transition-duration", "0s");
  await expect(page.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await action("Theme choices", "Restore", "Archived");
  await expect(page.getByText("No archived threads")).toBeVisible();
  await button("Archived").click();
  await expect(page.getByRole("navigation", { name: "Archived" })).toHaveCount(0);
  await action("Theme choices", "Unpin");
  await action("Theme choices", "Delete");
  await button("Delete").click();
  await expect(page.getByText("Theme choices", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("Keep this draft");
  await expect(page.getByText("Theme choices", { exact: true })).toHaveCount(0);
});

test("deleting a parent preserves a child and its draft across reload", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await send("Original parent");
  await expect(page.getByText("Received: Original parent")).toBeVisible();
  await threadAction("New subthread");
  await expect(button(/^Open parent thread, .+/)).toBeVisible();
  await prompt().fill("Keep child");
  await openThreadActions(page, "Original parent");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await button("Delete").click();
  await expect(button(/^Open parent thread, .+/)).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("Keep child");
  await expect(button(/^Open parent thread, .+/)).toHaveCount(0);
});
