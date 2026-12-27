import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { resolve } from "node:path";
import { rename } from "node:fs/promises";

test("a moved project keeps its history and warns until the folder returns", async ({
  desktop: { page, workspace, button, prompt },
}) => {
  const warning = page
    .getByRole("navigation", { name: "Projects" })
    .getByText("Folder unavailable");
  await rename(workspace, workspace + "-moved");
  try {
    await expect(warning).toBeVisible({ timeout: 12000 });
    await button("New thread in workspace").click();
    await expect(page.getByRole("alert")).toContainText("Restore it at its original location");
  } finally {
    await rename(workspace + "-moved", workspace);
  }
  await expect(warning).toHaveCount(0, { timeout: 12000 });
  await button("New thread in workspace").click();
  await expect(prompt()).toBeEditable();
});

test("review an isolated worktree proposal and reconnect to the child checkout", async ({
  desktop: { page, workspace, button, prompt, send, threadAction, git },
}) => {
  git("add", "index.html");
  git("commit", "-qm", "base");
  await send("delegate isolated");
  await expect(page.getByText("Draft ready", { exact: true })).toBeVisible();
  await button("Review changes, Review draft").click();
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
  const path = page.getByRole("navigation", { name: "Thread path" });
  const project = path.getByText("workspace", { exact: true });
  const branch = path.getByText("review/changes", { exact: true });
  async function expectChildCheckout() {
    await expect(owner.locator(".thread-name")).toHaveCount(2);
    await expect(project).toHaveAttribute("title", resolve(destination));
    await expect(branch).toBeVisible();
    await expect(owner.getByText("review/changes", { exact: true })).toBeVisible();
  }
  await expectChildCheckout();
  await page.reload();
  await expect(prompt()).toHaveValue("Check project files");
  await expectChildCheckout();
  await send("show checkout");
  await expect(page.locator(".message.agent")).toContainText("tuki-review-changes-");
  await button(/^Open parent thread, .+/).click();
  await expect(project).toHaveAttribute("title", workspace);
  await expect(branch).toHaveCount(0);
  await threadAction("Git worktrees");
  await expect(page.getByRole("dialog").getByText("review/changes", { exact: true })).toBeVisible();
});
