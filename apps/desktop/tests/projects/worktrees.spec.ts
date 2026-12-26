import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { resolve } from "node:path";

test("review an isolated worktree proposal and reconnect to the child checkout", async ({
  desktop: { page, workspace, button, prompt, send, threadAction, git },
}) => {
  git("add", "index.html");
  git("commit", "-qm", "base");
  await send("delegate isolated");
  await expect(page.getByText("Draft ready", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Review subthread draft.*Review changes/ }).click();
  await expect(button("Send message")).toBeDisabled();
  await button("Choose worktree").click();
  await expect(page.getByLabel("New branch", { exact: true })).toHaveValue("review/changes");
  await button("Create worktree").click();
  await expect(button("Choose worktree")).toHaveCount(0);
  await expect(prompt()).toHaveValue("Check project files");
  const destination = git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((s) => s.startsWith("worktree "))[1]!
    .slice(9);
  expect(destination).toContain("/.profile/managed/worktrees/");
  const projects = page.getByRole("navigation", { name: "Projects" });
  await expect(projects.locator(".project")).toHaveCount(2);
  const owner = projects.locator("section").filter({ has: button("workspace") });
  await expect(owner.locator(".thread-name")).toHaveCount(2);
  await expect(page.locator(".center .crumb span")).toHaveAttribute("title", resolve(destination));
  await page.reload();
  await expect(prompt()).toHaveValue("Check project files");
  await expect(owner.locator(".thread-name")).toHaveCount(2);
  await send("show checkout");
  await expect(page.locator(".message.agent")).toContainText("tuki-review-changes-");
  await button(/^Open parent thread, .+/).click();
  await expect(page.locator(".center .crumb span")).toHaveAttribute("title", workspace);
  await threadAction("Git worktrees");
  await expect(page.getByRole("dialog").getByText("review/changes", { exact: true })).toBeVisible();
});
