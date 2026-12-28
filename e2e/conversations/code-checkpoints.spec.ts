import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const client of ["Electron", "web"]) {
  test(
    client + " previews an agent edit before restoring one file",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const page = client === "Electron" ? desktop : web;
      await button(page, "New project").click();
      await page.getByRole("textbox", { name: "Project name" }).fill("Paths");
      await button(page, "Create project").click();
      const crumb = page.locator(".center .crumb span");
      await expect(crumb).toHaveText("Paths");
      const root = await crumb.getAttribute("title");
      if (!root) throw new Error("No project folder");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, windowsHide: true });
      const file = join(root, "routes.txt");
      const other = join(root, "guide.txt");
      const before = "Home\nLake\n";
      await writeFile(file, before);
      await writeFile(other, "Park\n");
      git("init", "-q");
      git("config", "commit.gpgSign", "false");
      git("config", "core.hooksPath", join(root, "disabled"));
      git("add", "routes.txt", "guide.txt");
      git("-c", "user.name=Example", "-c", "user.email=dev@example.com", "commit", "-qm", "Paths");
      await startAgent(page);
      // A direct edit is visible in Git but has no verified source for restore.
      await writeFile(other, "Edited outside Tuki.\n");
      await button(page, "Changes").click();
      await button(page, "Code checkpoints").click();
      await expect(page.getByRole("dialog")).toContainText("Direct agent edits");
      await button(page, "Close checkpoints").click();
      await button(page, "Changes").click();
      const message = page.getByRole("textbox", { name: "Message", exact: true });
      await message.fill("edit tracked file");
      await message.press("Enter");
      const approval = page.getByRole("group", { name: "Approval required" });
      const patch = approval.getByLabel("Proposed changes");
      await expect(patch).toContainText("routes.txt");
      await expect(patch).toContainText("-Lake");
      await expect(patch).toContainText("+Garden");
      await expect(patch).not.toContainText(root);
      await button(page, "Deny").click();
      await expect(page.getByText("Edit refused.", { exact: true })).toBeVisible();
      expect(await readFile(file, "utf8")).toBe(before);
      await message.fill("edit tracked file");
      await message.press("Enter");
      await button(page, "Allow once").click();
      await expect(page.getByText("Updated routes.", { exact: true })).toBeVisible();
      await writeFile(other, "Keep this edit.\n");
      await button(page, "Changes").click();
      await button(page, "Code checkpoints").click();
      const dialog = page.getByRole("dialog", { name: "Code checkpoints" });
      const open = dialog.getByRole("button", { name: "routes.txt Preview" });
      await open.click();
      await expect(dialog.getByLabel("Restore preview")).toContainText("-Garden");
      await expect(dialog.getByLabel("Restore preview")).toContainText("+Lake");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect(await readFile(file, "utf8")).toBe("Home\nGarden\n");
      await open.click();
      await dialog.getByRole("button", { name: "Restore file" }).click();
      await expect(page.getByText("Restored routes.txt")).toBeVisible();
      expect(await readFile(file, "utf8")).toBe(before);
      expect(await readFile(other, "utf8")).toBe("Keep this edit.\n");
      await expect(page.getByText("Updated routes.", { exact: true })).toBeVisible();
      await button(page, "Code checkpoints").click();
      await expect(dialog.getByText(/No eligible edits/)).toBeVisible();
      await button(page, "Close checkpoints").click();
      await writeFile(file, "First\n" + "Line\n".repeat(5000) + "Last\n");
      await message.fill("edit tracked file");
      await message.press("Enter");
      await expect(patch).toContainText("-First");
      await expect(patch).toContainText("-Last");
      await expect(patch).toContainText("+Garden");
      expect(await patch.locator("span").count()).toBeLessThan(100);
      await button(page, "Deny").click();
    },
  );
}
