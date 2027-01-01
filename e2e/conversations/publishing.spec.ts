import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { githubPeer, peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("a failed hook keeps the reviewed commit and pull request text on this computer", async ({
  workspace,
  page,
}, testInfo) => {
  const file = (path: string) => join(workspace.dir, path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", workspace.dir, ...args], {
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "topic");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  git("config", "commit.gpgSign", "false");
  git("config", "core.sshCommand", "false");
  git("config", "core.hooksPath", file("hooks"));
  git("remote", "add", "origin", "git@github.com:example/project.git");
  mkdirSync(file(".github"));
  writeFileSync(file(".github/pull_request_template.md"), "## Change");
  git("add", ".github");
  git("commit", "-qm", "Add template");
  const before = git("rev-parse", "HEAD");
  mkdirSync(file("hooks"));
  writeFileSync(file("hooks/pre-commit"), "#!/bin/sh\necho 'Check tree names' >&2\nexit 1\n", {
    mode: 0o755,
  });
  writeFileSync(file("garden.txt"), "Orchard");
  git("add", "garden.txt");
  await workspace.open(peer, {
    TUKI_TEST_GH_COMMAND: JSON.stringify([process.execPath, githubPeer, workspace.dir]),
  });
  await page.keyboard.press("Control+Shift+g");
  await page.getByLabel("Commit message").fill("Plant trees");
  const name = "Commit, push and open pull request";
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Review pull request" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Base branch").or(dialog.getByRole("alert"))).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByLabel("Base branch").fill("main");
  await dialog.getByLabel("Title", { exact: true }).fill("Update the orchard");
  await dialog
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("## Change\nPlant trees");
  await expect(dialog.getByText("garden.txt")).toBeVisible();
  const confirm = dialog.getByRole("button", { name, exact: true });
  for (const width of [1280, 620, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(confirm).toBeEnabled();
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      .toBe(true);
    await dialog.screenshot({ path: testInfo.outputPath("publish-" + width + ".png") });
  }
  expect(git("rev-parse", "HEAD")).toBe(before);
  expect(existsSync(file("writes"))).toBe(false);
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("Check tree names");
  await expect(dialog.getByLabel("Commit message")).toHaveValue("Plant trees");
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("Update the orchard");
  await expect(dialog.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
    "## Change\nPlant trees",
  );
  expect(git("rev-parse", "HEAD")).toBe(before);
  expect(existsSync(file("writes"))).toBe(false);
  await dialog.getByRole("button", { name: "Discard review" }).click();
  await expect(page.getByLabel("Commit message")).toHaveValue("Plant trees");
  await page.getByLabel("Commit message").fill("");
});
