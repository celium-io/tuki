import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { test } from "../fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";

test.use({ hasTouch: true });

test("review local work before settling a conversation", async ({ workspace, page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const desktop = await workspace.open(peer);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", workspace.dir, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    "Start",
  );
  writeFileSync(join(workspace.dir, ".gitignore"), "profile/\n");
  writeFileSync(join(workspace.dir, "routes.txt"), "Garden trail");
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Check route");
  await input.press("Enter");
  await expect(page.getByText("Received: Check route", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("button", { name: "Actions for Check route" }).tap();
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Settle anyway" });
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText("Uncommitted changes");
  await dialog.getByRole("button", { name: "Keep active" }).tap();
  await expect(page.getByRole("button", { name: "Actions for Check route" })).toBeVisible();
  await desktop.getByRole("button", { name: "Thread menu" }).click();
  await desktop.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const modal = desktop.getByRole("dialog");
  const accept = modal.getByRole("button", { name: "Settle anyway" });
  await expect(accept).toBeEnabled();
  writeFileSync(join(workspace.dir, "map.txt"), "Workshop");
  await accept.click();
  await expect(modal.getByRole("alert")).toContainText(/review/i);
  await expect(accept).toBeDisabled();
  await modal.getByRole("button", { name: "Check again" }).click();
  await accept.click();
  await expect(page.getByRole("button", { name: "Settled", exact: true })).toBeVisible();
  await expect(modal).toHaveCount(0);
});
