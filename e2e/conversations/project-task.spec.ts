import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ separateProject: true });

test("only the desktop owner can choose and start a task in another project", async ({
  workspace,
  page,
}) => {
  const root = join(dirname(workspace.dir), "payments");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "core.hooksPath=disabled",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    "base",
  );
  const commit = git("rev-parse", "HEAD");
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string) {
    await expect(input).toHaveValue("");
    await input.fill(text);
    await input.press("Enter");
  }
  await send("Prepare review");
  await expect(desktop.getByText("Received: Prepare review", { exact: true })).toBeVisible();
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  await expect(tools).not.toBeChecked();
  await tools.click();
  await expect(tools).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await send("tuki:" + JSON.stringify({ name: "tuki_project_create", arguments: { root } }));
  await expect(desktop.locator(".message.agent").last()).toContainText("threadCount");
  await send(
    "tuki:" +
      JSON.stringify({
        name: "request_project_task",
        arguments: { title: "Review payments", task: "Check invoice validation" },
      }),
  );
  const trigger = desktop.getByRole("button", { name: "Review project task" });
  await trigger.click();
  await expect(page.getByRole("button", { name: "Review project task" })).toHaveCount(0);
  const dialog = desktop.getByRole("dialog", { name: "Review payments" });
  const start = dialog.getByRole("button", { name: "Start task" });
  await expect(start).toBeDisabled();
  await dialog.getByLabel("Destination project").selectOption({ index: 1 });
  await expect(dialog).toContainText(commit);
  await expect(dialog).toContainText("Check invoice validation");
  await expect(dialog).toContainText(root);
  await expect(dialog).toContainText("New worktree");
  for (const width of [390, 1280]) {
    await desktop.setViewportSize({ width, height: 720 });
    await expect(start).toBeEnabled();
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await start.click();
  await expect(trigger).toHaveCount(0);
  await expect
    .poll(() => git("worktree", "list", "--porcelain"))
    .toContain("branch refs/heads/tuki/task-");
});
