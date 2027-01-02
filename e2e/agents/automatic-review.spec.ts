import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("review a blocked action in the draft without executing it", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("guardian denial");
  await composer.press("Enter");
  const row = page.locator("details.tool").filter({ hasText: "Remove old garden notes" });
  await expect(row).toBeVisible();
  await row.locator("summary").click();
  await expect(composer).toHaveValue("");
  await expect(row).toContainText("Blocked by automatic review");
  await expect(row).toContainText("The action may delete files.");
  await expect(row).not.toContainText("private-review-input");
  await composer.fill("First check the backup.");
  await row.getByRole("button", { name: "Ask again" }).click();
  await expect(composer).toHaveValue(/First check the backup\.\n.*Remove old garden notes/);
  await expect(page.locator(".message.user")).toHaveCount(1);
});
