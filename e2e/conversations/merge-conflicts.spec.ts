import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function orchard(page: Page, encoded = false) {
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
  const coffee = join(root, "coffee.txt");
  const clover = join(root, "clover.txt");
  await writeFile(path, "Base\n");
  if (encoded) {
    await writeFile(coffee, "Cafe\n");
    await writeFile(clover, "Green\n");
  }
  git("add", ".");
  git("commit", "-qm", "Start");
  git("switch", "-qc", "topic");
  await writeFile(path, "Lake\n");
  if (encoded) {
    await writeFile(coffee, Buffer.from([67, 97, 102, 232, 10]));
    await writeFile(clover, Buffer.from([242, 10]));
  }
  git("commit", "-qam", "Add lake");
  git("switch", "-q", "main");
  await writeFile(path, "Park\n");
  if (encoded) {
    await writeFile(coffee, Buffer.from([67, 97, 102, 233, 10]));
    await writeFile(clover, Buffer.from([241, 10]));
  }
  git("commit", "-qam", "Add park");
  return { git, path, coffee, clover };
}

for (const client of ["Electron", "narrow web"]) {
  test(
    client + " reviews the actual merge result and stages a manual resolution",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const page = client === "Electron" ? desktop : web;
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const { git, path } = await orchard(page);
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

  test(
    client + " rejects a restored file after reviewing another resolution",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const page = client === "Electron" ? desktop : web;
      const { git, path, coffee, clover } = await orchard(page, true);
      expect(() => git("merge", "topic")).toThrow();
      const stages = git("ls-files", "-u");
      const neighbors = [await readFile(coffee), await readFile(clover)];
      const saved = "Important manual edit\n";
      await writeFile(path, saved);
      await web.setViewportSize({ width: 390, height: 844 });
      await page.keyboard.press("Control+Shift+g");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("Repository").click();
      const dialog = page.getByRole("dialog", { name: "Git repository" });
      const file = (name: string) =>
        dialog.getByRole("button", { name: new RegExp(name + ".*Both modified") });
      const panel = dialog.locator(".ws-conflicts");
      await file("garden.txt").waitFor();
      for (const name of ["coffee.txt", "clover.txt"]) {
        await file(name).click();
        await expect(panel).toContainText(/non-UTF-8/);
        await expect(panel).toContainText("external merge tool");
        await expect(button("Keep incoming version")).toHaveCount(0);
        await expect(button("Keep current version")).toHaveCount(0);
        await expect(button("Stage resolution")).toHaveCount(0);
      }
      await writeFile(path, "Temporary scratch\n");
      await file("garden.txt").click();
      await expect(dialog.getByLabel("Conflict in garden.txt")).toContainText("Temporary scratch");
      const choice = client === "Electron" ? "Keep incoming version" : "Stage resolution";
      await dialog.getByText("Compare with current version").click();
      await expect(dialog.getByRole("region", { name: "current version" })).toHaveText("Park");
      await dialog.getByText("Compare with incoming version").click();
      await expect(dialog.getByRole("region", { name: "incoming version" })).toHaveText("Lake");
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await button(choice).click();
      await button("Back").click();
      expect(git("ls-files", "-u")).toBe(stages);
      await button(choice).click();
      await writeFile(path, saved);
      await button("Confirm " + choice.toLowerCase()).click();
      await expect(dialog).toContainText(/changed/);
      expect(await readFile(path, "utf8")).toBe(saved);
      expect(git("ls-files", "-u")).toBe(stages);
      await button("Refresh").click();
      await file("garden.txt").click();
      await expect(dialog.getByLabel("Conflict in garden.txt")).toContainText(saved.trim());
      await button("Stage resolution").click();
      await button("Confirm stage resolution").click();
      await expect(dialog).toContainText("Staged the resolution");
      expect(git("show", ":garden.txt")).toBe(saved.trim());
      expect([await readFile(coffee), await readFile(clover)]).toEqual(neighbors);
      await button("Close repository").click();
      await page.getByText("coffee.txt", { exact: true }).click();
      await expect(page.getByText(/Non-UTF-8 text/)).toContainText("external tool");
      await expect(page.getByRole("checkbox", { name: "Viewed" })).toHaveCount(0);
      await button("Resolve conflict").click();
      await expect(dialog).toContainText("external merge tool");
      await expect(button("Keep current version")).toHaveCount(0);
    },
  );
}
