import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

for (const client of ["Electron", "narrow web"]) {
  test(
    client + " reviews the actual merge result and stages a manual resolution",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const page = client === "Electron" ? desktop : web;
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("New project").click();
      await page.getByRole("textbox", { name: "Project name" }).fill("Orchard");
      await button("Create project").click();
      const project = page.locator(".center .crumb span");
      await expect(project).toHaveText("Orchard");
      const root = await project.getAttribute("title");
      if (!root) throw Error("Missing project folder");
      const path = join(root, "garden.txt");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main", "--template=");
      git("config", "user.name", "River Lane");
      git("config", "user.email", "river@example.invalid");
      git("config", "commit.gpgSign", "false");
      git("config", "core.hooksPath", join(root, "disabled"));
      git("config", "core.autocrlf", "false");
      await writeFile(path, "Base\n");
      git("add", ".");
      git("commit", "-qm", "Start");
      git("switch", "-qc", "topic");
      await writeFile(path, "Lake\n");
      git("commit", "-qam", "Add lake");
      git("switch", "-q", "main");
      await writeFile(path, "Park\n");
      git("commit", "-qam", "Add park");
      const before = git("rev-parse", "HEAD");
      await web.setViewportSize({ width: 390, height: 844 });
      const dialog = page.getByRole("dialog", { name: "Git repository" });
      await page.keyboard.press("Control+Shift+g");
      await button("Repository").click();
      await button("History").click();
      await dialog.getByLabel("Compare with").selectOption("refs/heads/topic");
      await button("Incoming").click();
      await dialog.getByRole("button", { name: /Add lake.*River Lane/ }).click();
      await button("garden.txt").click();
      await expect(dialog.locator('[data-sign="+"]')).toHaveText("+Lake");
      await button("Back to commits").click();
      await button("Merge into main").click();
      await button("Confirm merge").click();
      await expect(dialog.getByRole("button", { name: /garden.txt.*Both modified/ })).toBeVisible();
      await expect(dialog.getByRole("button", { name: /Refresh/ })).toHaveCount(1);
      await expect(page.locator('[aria-label="Git changes"]')).toContainText("garden.txt");
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      git("add", "garden.txt");
      await button("Refresh").click();
      await expect(dialog.getByText("Staged conflict markers")).toBeVisible();
      await button("Review markers").click();
      await expect(button("Confirm commit with markers")).toBeEnabled();
      await button("Back").click();
      expect(git("rev-parse", "HEAD")).toBe(before);
      await button("Abort merge").click();
      await button("Confirm abort merge").click();
      await expect(dialog).toBeHidden();
      expect(git("status", "--porcelain")).toBe("");
      await button("Repository").click();
      await button("History").click();
      await dialog.getByLabel("Compare with").selectOption("refs/heads/topic");
      await button("Incoming").click();
      await button("Merge into main").click();
      await button("Confirm merge").click();
      await expect(dialog.getByText("garden.txt", { exact: true })).toBeVisible();
      await writeFile(path, "Park and lake\n");
      if (client === "narrow web") {
        await button("Close repository").click();
        await page.getByText("garden.txt", { exact: true }).click();
        await button("Resolve conflict").click();
      } else {
        await button("Refresh").click();
        await dialog.getByRole("button", { name: /garden.txt.*Both modified/ }).click();
      }
      await expect(dialog.getByLabel("Conflict in garden.txt")).toContainText("Park and lake");
      await button("Stage resolution").click();
      await button("Confirm stage resolution").click();
      if (client === "narrow web") {
        await expect(dialog).toBeHidden();
        await expect(button("Resolve conflict")).toHaveCount(0);
        await button("Repository").click();
      }
      await expect(button("Complete merge")).toBeEnabled();
      await expect(button("Abort merge")).toBeDisabled();
      await button("Complete merge").click();
      await button("Confirm complete merge").click();
      await expect(dialog).toBeHidden();
      expect(git("show", "HEAD:garden.txt")).toBe("Park and lake");
      expect(git("log", "-1", "--format=%B")).toBe("Merge branch 'topic'");
      expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "topic"));
    },
  );
}
