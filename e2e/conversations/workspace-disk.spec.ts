import { test, startAgent } from "../fixtures/scripted-workspace.ts";
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile, unlink, readFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";

for (const client of ["web", "desktop"]) {
  test(
    client + " stages only the version displayed in Changes",
    async ({ workspace, page: web }) => {
      const root = workspace.dir;
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8" });
      git("init", "-q", "-b", "main");
      await writeFile(join(root, ".git", "info", "exclude"), "profile/\n");
      await writeFile(join(root, "route.txt"), "Original");
      git("add", "route.txt");
      git(
        "-c",
        "user.name=Example",
        "-c",
        "user.email=author@example.org",
        "commit",
        "-qm",
        "Start",
      );
      const desktop = await workspace.open(peer);
      const page = client === "web" ? web : desktop;
      await page.keyboard.press("Control+Shift+g");
      const panel = page.getByRole("region", { name: "Git changes" });
      const button = (name: string) => panel.getByRole("button", { name, exact: true });
      for (const [path, status] of [
        ["route.txt", "M"],
        ["map.txt", "?"],
      ] as const) {
        const file = join(root, path);
        await writeFile(file, "North trail");
        await button("Refresh").click();
        await button(status + " " + path).click();
        await expect(panel.getByLabel("File contents", { exact: true })).toContainText(
          "North trail",
        );
        await writeFile(file, "South trail");
        await button("Stage " + path).click();
        await expect(panel.getByRole("alert")).toContainText(/review/i);
        expect(git("diff", "--cached", "--name-only")).not.toContain(path);
        await expect(panel.getByLabel("File contents", { exact: true })).toContainText(
          "South trail",
        );
        await button("Stage " + path).click();
        await expect(button("Unstage " + path)).toBeVisible();
        expect(git("show", ":" + path)).toBe("South trail");
      }
    },
  );
  test(
    client + " refreshes after tools, turns and focus without replacing unsaved edits",
    async ({ workspace, page: web }) => {
      const root = workspace.dir;
      execFileSync("git", ["init", "-q", "-b", "main", root], { windowsHide: true });
      await writeFile(join(root, ".gitignore"), "profile/\n.hold-edit\n");
      await writeFile(join(root, ".hold-edit"), "");
      const desktop = await workspace.open(peer);
      const p = client === "web" ? web : desktop;
      const button = (name: string) => p.getByRole("button", { name, exact: true });
      await startAgent(p);
      await p.keyboard.press("Control+Shift+g");
      await button("Stage .gitignore").waitFor();
      await p
        .getByRole("textbox", { name: "Message", exact: true })
        .fill("Update garden notes today");
      await button("Send message").click();
      try {
        await expect(button("Stage notes.txt")).toBeVisible({ timeout: 4000 });
        await writeFile(join(root, "turn.txt"), "outside the tool");
      } finally {
        await unlink(join(root, ".hold-edit"));
      }
      await expect(button("Stage turn.txt")).toBeVisible({ timeout: 4000 });
      await button("Files").click();
      await button("notes.txt").click();
      const file = p.getByLabel("File contents", { exact: true });
      await expect(file).toContainText("today");
      await writeFile(join(root, "notes.txt"), "tomorrow");
      await p.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(file).toContainText("tomorrow");
      await button("Edit file").click();
      await p.getByLabel("Edit file contents").focus();
      await p.keyboard.type("Draft");
      await writeFile(join(root, "notes.txt"), "another edit");
      await p.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(p.getByRole("dialog").getByRole("alert")).toContainText("changed");
      await expect(p.getByLabel("Edit file contents")).toContainText("Draft");
      await expect(button("Save changes")).toBeDisabled();
      expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("another edit");
    },
  );
  test(
    client + " creates, renames and reviews file removal without overwriting an outside edit",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer),
        p = client === "web" ? web : desktop;
      const button = (name: string) => p.getByRole("button", { name, exact: true });
      await button("New project").click();
      await p.getByRole("textbox", { name: "Project name" }).fill("Trails");
      await button("Create project").click();
      const project = p.locator(".center .crumb span");
      await expect(project).toHaveText("Trails");
      const root = await project.getAttribute("title");
      if (!root) throw new Error("No project folder");
      await button("Files").click();
      await button("New file").click();
      await p.getByLabel("File name", { exact: true }).fill("plan.txt");
      await button("Create file").click();
      await button("Rename file").click();
      await p.getByLabel("File name", { exact: true }).fill("garden.txt");
      await p.getByRole("dialog").getByRole("button", { name: "Rename file" }).click();
      await button("File tab garden.txt").waitFor();
      await button("Delete file").click();
      await button("Cancel").click();
      await button("Delete file").click();
      await button("Move to Trash").waitFor();
      await writeFile(join(root, "garden.txt"), "outside");
      await button("Move to Trash").click();
      await expect(p.getByRole("dialog").getByRole("alert")).toContainText("changed");
      expect(await readFile(join(root, "garden.txt"), "utf8")).toBe("outside");
    },
  );
  test(
    client + " keeps filtered staging in place and bounds large change lists",
    async ({ workspace, page: web }) => {
      const root = workspace.dir;
      execFileSync("git", ["init", "-q", "-b", "main", root], { windowsHide: true });
      const folder =
        "documentation/features/authoring/examples/very-long-collection-of-project-notes";
      await mkdir(join(root, folder), { recursive: true });
      await writeFile(join(root, folder, "garden.txt"), "new");
      await writeFile(join(root, ".gitignore"), "profile/\n");
      await Promise.all(
        Array.from({ length: 550 }, (_, i) => writeFile(join(root, "note-" + (1000 + i)), "new")),
      );
      const desktop = await workspace.open(peer),
        p = client === "web" ? web : desktop;
      await p.keyboard.press("Control+Shift+g");
      const panel = p.getByRole("region", { name: "Git changes" });
      const list = panel.locator(".ws-list");
      await panel.getByRole("button", { name: "Stage .gitignore" }).waitFor();

      await panel.evaluate((el) => {
        el.style.width = "310px";
      });
      const basename = panel.getByText("garden.txt", { exact: true });
      await expect(basename).toBeVisible();
      expect(
        await basename.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().right <=
              el.closest(".ws-list")!.getBoundingClientRect().right,
        ),
      ).toBe(true);
      expect.soft(await panel.locator(".ws-change").count()).toBeLessThan(100);
      const filter = panel.getByPlaceholder("Filter changes");
      await filter.fill("note-");
      await list.evaluate((el) => (el.scrollTop = 1200));
      const stage = panel.locator('button[aria-label^="Stage note-"]').filter({ visible: true });
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(800);
      const visibleStage = () =>
        list.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          return Array.from(el.querySelectorAll("button")).find((b) => {
            const rect = b.getBoundingClientRect();
            return (
              b.ariaLabel?.startsWith("Stage note-") &&
              rect.top > bounds.top + 40 &&
              rect.bottom < bounds.bottom
            );
          })?.ariaLabel;
        });
      await expect.poll(visibleStage).toMatch(/^Stage note-/);
      const name = await visibleStage();
      await expect(stage).not.toHaveCount(0);
      await panel.getByRole("button", { name: name!, exact: true }).press("Enter");
      await expect(panel.getByRole("status").filter({ hasText: "Staged note-" })).toBeVisible();
      await expect(filter).toHaveValue("note-");
      expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(800);
      await expect
        .poll(() => p.evaluate(() => document.activeElement?.ariaLabel))
        .toMatch(/Stage note-/);
      await panel.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect(filter).toHaveValue("note-");
      await expect(panel.getByRole("status").filter({ hasText: "Staged note-" })).toHaveCount(0);
      expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(800);
    },
  );
}

test("Open file and @ search beyond the first ten thousand Git names", async ({ workspace }) => {
  const root = workspace.dir;
  const git = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8", input });
  git(["init", "-q", "-b", "main"]);
  const oid = git(["hash-object", "-w", "--stdin"], "last").trim();
  await writeFile(join(root, "zz-garden.txt"), "last");
  git(["add", "zz-garden.txt"]);
  git(
    ["update-index", "--index-info"],
    Array.from({ length: 10001 }, (_, i) => "100644 " + oid + "\tfile-" + i + "\n").join(""),
  );
  const page = await workspace.open(peer);
  await startAgent(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("zz-garden");
  const match = page.getByRole("option", { name: /zz-garden.txt/ });
  await match.click();
  await expect(page.getByLabel("File contents", { exact: true })).toContainText("last");
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("@zz-garden");
  await expect(match).toBeVisible();
  await prompt.press("Enter");
  await expect(prompt).toHaveValue('@"zz-garden.txt" ');
});

test("an open commit review never accepts a changed staged version", async ({ workspace }) => {
  const root = workspace.dir;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
  git("init", "-q", "-b", "main");
  const file = join(root, "review.txt");
  await writeFile(file, "reviewed");
  git("add", "review.txt");
  const page = await workspace.open(peer);
  await page.keyboard.press("Control+Shift+g");
  const message = page.getByLabel("Commit message");
  await message.fill("Keep this message");
  await page.getByRole("button", { name: "Commit staged", exact: true }).click();
  const confirm = page.getByRole("button", { name: "Confirm commit" });
  await expect(confirm).toBeVisible();
  await writeFile(file, "a different version");
  git("add", "review.txt");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(confirm).toHaveCount(0);
  await expect(message).toHaveValue("Keep this message");
});
