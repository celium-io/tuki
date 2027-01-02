import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const client of ["Electron", "web"]) {
  test(`${client} resumes local diff review and reopens only the edited file`, async ({
    workspace,
    page: web,
  }) => {
    const desktop = await workspace.open(peer);
    const [page, other] = client === "Electron" ? [desktop, web] : [web, desktop];
    await button(page, "New project").click();
    await page.getByRole("textbox", { name: "Project name" }).fill("Trails");
    await button(page, "Create project").click();
    const project = page.locator(".center .crumb span");
    await expect(project).toHaveText("Trails");
    await expect(button(page, "Select model, Claude Code, Demo")).toBeVisible();
    const root = await project.getAttribute("title");
    if (!root) throw new Error("No project folder");
    await button(other, "New thread in Trails").click();
    await expect(other.locator(".center .crumb span")).toHaveText("Trails");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8" });
    git("init", "-q");
    git("config", "core.hooksPath", join(root, "disabled"));
    git("config", "commit.gpgSign", "false");
    const names = ["garden.txt", "park.txt"];
    for (const path of names) await writeFile(join(root, path), "Trail\n");
    git("add", ...names);
    git("-c", "user.name=Example", "-c", "user.email=demo@example.org", "commit", "-qm", "Trails");
    for (const path of names) await writeFile(join(root, path), "Creek\n");
    const index = git("ls-files", "--stage");
    const changes = (p: Page) => button(p, "Changes").click();
    const panel = page.getByRole("region", { name: "Git changes" });
    const viewed = panel.getByRole("checkbox", { name: "Viewed" });
    const next = button(page, "Next unread");
    await changes(page);
    await expect(panel.getByText("0/2 reviewed")).toBeVisible();
    await next.click();
    await expect(panel.locator(".ws-title")).toHaveText("Changes / garden.txt");
    await viewed.press("Space");
    await expect(viewed).toBeChecked();
    await next.click();
    await expect(panel.locator(".ws-title")).toHaveText("Changes / park.txt");
    await viewed.click();
    await expect(viewed).toBeChecked();
    await expect(panel.getByText("2/2 reviewed")).toBeVisible();
    await expect(next).toBeDisabled();
    await button(page, "Files").click();
    await expect(page.getByRole("region", { name: "Project files" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await changes(page);
    await expect(panel.getByText("2/2 reviewed")).toBeVisible();
    await panel.getByText("park.txt", { exact: true }).click();
    await expect(viewed).toBeChecked();
    // Refresh the unchanged neighbor without relying on a window focus event.
    await writeFile(join(root, "garden.txt"), "River\n");
    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect(panel.getByText("1/2 reviewed")).toBeVisible();
    await expect(viewed).toBeChecked();
    await next.click();
    await expect(panel.getByLabel("File contents")).toContainText("+River");
    await viewed.click();
    await expect(panel.getByText("2/2 reviewed")).toBeVisible();
    await changes(other);
    await expect(other.getByText("0/2 reviewed")).toBeVisible();
    await button(other, "Files").click();
    await other.getByText("garden.txt", { exact: true }).click();
    async function edit(text: string) {
      await button(other, "Edit file").click();
      await other.getByLabel("Edit file contents").focus();
      await other.keyboard.press("ControlOrMeta+a");
      await other.keyboard.type(text);
      await other.keyboard.press("Enter");
      await button(other, "Save changes").click();
      await expect(other.getByLabel("File contents", { exact: true })).toContainText(text);
    }
    await edit("Grove");
    await button(page, "Go back").click();
    await expect(panel.getByText("1/2 reviewed")).toBeVisible();
    await next.click();
    await expect(panel.locator(".ws-title")).toHaveText("Changes / garden.txt");
    await expect(panel.getByLabel("File contents")).toContainText("+Grove");
    await expect(viewed).not.toBeChecked();
    await edit("Brook");
    await viewed.click();
    await expect(panel.getByRole("alert")).toContainText("This diff changed");
    await expect(viewed).not.toBeChecked();
    await expect(panel.getByText("1/2 reviewed")).toBeVisible();
    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect(panel.getByLabel("File contents")).toContainText("+Brook");
    await viewed.click();
    await expect(viewed).toBeChecked();
    await expect(panel.getByText("2/2 reviewed")).toBeVisible();
    await viewed.click();
    await expect(viewed).not.toBeChecked();
    await button(page, "Go back").click();
    await expect(panel.getByText("1/2 reviewed")).toBeVisible();
    await expect(panel.getByRole("button", { name: /M park.txt Viewed/ })).toBeVisible();
    expect(git("ls-files", "--stage")).toBe(index);
    await expect(page.locator(".message.user")).toHaveCount(0);
  });
}
