import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewPeer, peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function trackedRoutes(page: Page, before: string) {
  await button(page, "New project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Paths");
  await button(page, "Create project").click();
  const crumb = page.locator(".center .crumb span");
  await expect(crumb).toHaveText("Paths");
  const root = await crumb.getAttribute("title");
  if (!root) throw new Error("No project folder");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
  const file = join(root, "routes.txt");
  const other = join(root, "guide.txt");
  await writeFile(file, before);
  await writeFile(other, "Park\n");
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", join(root, "disabled"));
  git("add", "routes.txt", "guide.txt");
  git("-c", "user.name=Example", "-c", "user.email=dev@example.com", "commit", "-qm", "Paths");
  return { file, other, root, git };
}

for (const client of ["Electron", "web"]) {
  test(
    client + " opens a frozen shell turn and restores only reviewed files",
    async ({ workspace, page: web }, info) => {
      const target = { file: "garden.txt", revision: "Last turn", line: 1 };
      const expected = [
        { ...target, side: "removed", text: "Mint" },
        { ...target, side: "added", text: "Rosemary" },
      ];
      const desktop = await workspace.open(peer, {
        TUKI_TEST_REVIEW_COMMAND: JSON.stringify([
          process.execPath,
          reviewPeer,
          "--expect-lines",
          JSON.stringify(expected),
        ]),
      });
      const page = client === "Electron" ? desktop : web;
      const { root, git, other } = await trackedRoutes(page, "Home\n");
      await writeFile(join(root, "garden.txt"), "Mint");
      await writeFile(join(root, "old.txt"), "Old");
      await writeFile(join(root, ".gitignore"), "ignored.txt\n");
      git("switch", "-qc", "garden");
      git("add", "garden.txt", "old.txt", ".gitignore");
      git(
        "-c",
        "user.name=Example",
        "-c",
        "user.email=dev@example.com",
        "commit",
        "-qm",
        "Plant herbs",
      );
      await writeFile(other, "Keep my edit.");
      await startAgent(page);
      const message = page.getByRole("textbox", { name: "Message", exact: true });
      await message.fill("Run garden cleanup");
      await message.press("Enter");
      await button(page, "Review changes (3 files)").click();
      const scope = page.getByRole("combobox", { name: "Change scope" });
      await expect(scope).toHaveValue("turn");
      const panel = page.getByRole("region", { name: "Git changes" });
      await expect(panel.getByRole("checkbox")).toHaveCount(3);
      await expect(panel).not.toContainText("guide.txt");
      await panel.getByRole("button", { name: /garden.txt Edited/ }).click();
      await expect(panel.getByLabel("Changes to garden.txt")).toContainText("+Rosemary");
      await panel.screenshot({ path: info.outputPath("last-turn.png") });
      await writeFile(join(root, "garden.txt"), "Later working edit");
      await panel.getByLabel("Restore new.txt").check();
      await button(page, "View all diffs").click();
      const turn = panel.getByRole("region", { name: "Last turn changes" });
      const lines = turn.getByRole("region", { name: "Changed lines" });
      await expect(lines).toContainText("+Rosemary");
      await expect(lines).toContainText("+New");
      await expect(lines).toContainText("-Old");
      await expect(lines).not.toContainText("Later working edit");
      await expect(lines).not.toContainText("guide.txt");
      await button(page, "Split").click();
      await expect(lines).toContainText("-Mint");
      await expect(lines).toContainText("+Rosemary");
      await expect(lines.locator(".dv-line").filter({ hasText: "-Mint" })).toContainText(
        "+Rosemary",
      );
      await panel.screenshot({ path: info.outputPath("turn-diffs.png") });
      await button(page, "Review with agent").click();
      await expect(turn.getByLabel("What to review")).toHaveValue("files");
      await expect(turn.getByRole("option", { name: /All tracked/ })).toHaveCount(0);
      await expect(turn.getByLabel(/new.txt · Last turn/)).not.toBeChecked();
      await turn.getByLabel(/garden.txt · Last turn/).check();
      await expect(turn.getByRole("checkbox", { name: /Test assistant/ })).toBeChecked();
      await button(page, "Start review").click();
      await expect(turn.locator(".dv-finding")).toContainText("Test assistant");
      await button(page, "Back to changes").click();
      await expect(panel.getByLabel("Changes to garden.txt")).toContainText("+Rosemary");
      await expect(panel.getByLabel("Restore new.txt")).toBeChecked();
      await expect(panel.getByLabel("Restore garden.txt")).not.toBeChecked();
      await writeFile(join(root, "garden.txt"), "Rosemary");
      await button(page, "Select all").click();
      await button(page, "Preview restore (3)").click();
      await expect(panel.getByLabel("Changes to garden.txt")).toContainText("+Mint");
      await expect(panel.getByLabel("Changes to old.txt")).toContainText("+Old");
      await expect(panel.getByLabel("Changes to new.txt")).toContainText("-New");
      await button(page, "Cancel").click();
      expect(await readFile(join(root, "garden.txt"), "utf8")).toBe("Rosemary");
      await button(page, "Preview restore (3)").click();
      await expect(button(page, "Restore files")).toBeEnabled();
      await panel.screenshot({ path: info.outputPath("restore.png") });
      await button(page, "Restore files").click();
      await expect(button(page, "Undo restore")).toBeVisible();
      expect(await readFile(join(root, "garden.txt"), "utf8")).toBe("Mint");
      expect(await readFile(other, "utf8")).toBe("Keep my edit.");
      await button(page, "Undo restore").click();
      await button(page, "Confirm undo").click();
      await expect(panel).toContainText("Restore undone.");
      expect(await readFile(join(root, "garden.txt"), "utf8")).toBe("Rosemary");
      await scope.selectOption("branch");
      await expect(panel).toContainText("Changes on garden since it split from main.");
      await expect(panel).toContainText("Changed files (3)");
      await scope.selectOption("commit");
      await panel.getByRole("button", { name: /Plant herbs/ }).click();
      await expect(panel).toContainText("Changed files (3)");
      await scope.selectOption("uncommitted");
      await expect(button(page, "Stage guide.txt")).toBeVisible();
      await expect(page.locator(".ws-panel")).toHaveCount(1);
      if (client === "web") {
        await scope.selectOption("turn");
        await expect(panel.locator(".ws-turn-file")).toHaveCount(3);
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await expect(panel.getByRole("checkbox")).toHaveCount(3);
          await expect
            .poll(() => panel.evaluate((e) => e.scrollWidth - e.clientWidth))
            .toBeLessThanOrEqual(1);
          await button(page, "View all diffs").click();
          await expect(turn.locator(".dv-finding")).toHaveCount(1);
          await expect(lines).toContainText("+Rosemary");
          await expect
            .poll(() => panel.evaluate((e) => e.scrollWidth - e.clientWidth))
            .toBeLessThanOrEqual(1);
          await panel.screenshot({ path: info.outputPath("turn-" + width + ".png") });
          await button(page, "Back to changes").click();
        }
        await panel.getByLabel("Restore new.txt").check();
        await button(page, "Preview restore (1)").click();
        await button(page, "Restore files").click();
        await expect(button(page, "Undo restore")).toBeVisible();
        await button(page, "View all diffs").click();
        await expect(lines).toContainText("+New");
        await message.fill("Run garden update");
        await message.press("Enter");
        await expect(panel.getByText("No file changes captured.")).toBeVisible();
        await expect(panel.getByText("Earlier restore")).toBeVisible();
        await expect(turn).toHaveCount(0);
        await button(page, "Undo restore").click();
        await button(page, "Confirm undo").click();
        await expect
          .poll(() => readFile(join(root, "new.txt"), "utf8").catch(() => null))
          .toBe("New");
        await expect(panel.getByText("Earlier restore")).toHaveCount(0);
      }
    },
  );

  test(
    client + " previews an agent edit before restoring one file",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const page = client === "Electron" ? desktop : web;
      const before = "Home\nLake\n";
      const { file, other, root } = await trackedRoutes(page, before);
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
      await expect(patch).not.toContainText("Line endings");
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
      await expect(dialog.getByText(/Line endings/)).toHaveCount(0);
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
      const crlf = "Home\r\nGarden\r\n";
      await writeFile(file, crlf);
      await message.fill("edit tracked file");
      await message.press("Enter");
      await expect(patch).toContainText("Line endings only · CRLF → LF");
      expect(await readFile(file, "utf8")).toBe(crlf);
      await button(page, "Allow once").click();
      await expect(page.getByText("Updated routes.", { exact: true })).toHaveCount(2);
      expect(await readFile(file, "utf8")).toBe("Home\nGarden\n");
      await button(page, "Code checkpoints").click();
      await open.click();
      await expect(dialog.getByText("Line endings only · LF → CRLF")).toBeInViewport();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect(await readFile(file, "utf8")).toBe("Home\nGarden\n");
      await open.click();
      await dialog.getByRole("button", { name: "Restore file" }).click();
      await expect(dialog).toHaveCount(0);
      expect(await readFile(file, "utf8")).toBe(crlf);
      await writeFile(file, "Home\r\nLake\r\n");
      await message.fill("edit tracked file");
      await message.press("Enter");
      await expect(patch).toContainText("Line endings · CRLF → LF");
      await expect(patch).toContainText("-Lake");
      await expect(patch).toContainText("+Garden");
      await button(page, "Deny").click();
      await expect(page.getByText("Edit refused.", { exact: true })).toHaveCount(2);
      expect(await readFile(file, "utf8")).toBe("Home\r\nLake\r\n");
      const denied = "First\n" + "Line\n".repeat(5000) + "Last\n";
      await writeFile(file, denied);
      await message.fill("edit tracked file");
      await message.press("Enter");
      await expect(patch).toContainText("-First");
      await expect(patch).toContainText("-Last");
      await expect(patch).toContainText("+Garden");
      expect(await patch.locator("span").count()).toBeLessThan(100);
      await button(page, "Deny").click();
      await expect(page.getByText("Edit refused.", { exact: true })).toHaveCount(3);
      expect(await readFile(file, "utf8")).toBe(denied);
      await button(page, "Code checkpoints").click();
      await expect(dialog.getByText(/No eligible edits/)).toBeVisible();
    },
  );
}

// The two replacement lines plus 599 removals exceed the 600-edit diff budget.
for (const { lines, prefix, stale } of [
  { lines: 599, prefix: "id", stale: "file" },
  { lines: 650, prefix: "Waypoint ", stale: "branch" },
]) {
  test(
    "review and restore " + lines + " uncommitted lines across viewers",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const [page, second] = lines === 599 ? [desktop, web] : [web, desktop];
      const { file, other, git } = await trackedRoutes(page, "Home\r\nLake\r\n");
      const ending = lines === 650 ? "\r\n" : "\n";
      const before = Array.from({ length: lines }, (_, i) => prefix + i + ending).join("");
      const edited = "Home\nGarden\n";
      await writeFile(file, before);
      await startAgent(page);
      const message = page.getByRole("textbox", { name: "Message", exact: true });
      await message.fill("edit tracked file");
      await message.press("Enter");
      await expect(page.getByLabel("Proposed changes")).toContainText(prefix + (lines - 1));
      await button(page, "Allow once").click();
      await expect(page.getByText("Updated routes.", { exact: true })).toBeVisible();
      await second.locator(".thread-name").filter({ hasText: "edit tracked file" }).click();
      await expect(second.getByText("Updated routes.", { exact: true })).toBeVisible();
      await writeFile(other, "Keep this edit.\n");
      const dialog = page.getByRole("dialog", { name: "Code checkpoints" });
      const preview = dialog.getByRole("button", { name: "routes.txt Preview" });
      const restore = dialog.getByRole("button", { name: "Restore file" });
      for (const viewer of [page, second]) {
        await button(viewer, "Changes").click();
        await button(viewer, "Code checkpoints").click();
        const review = viewer.getByRole("dialog", { name: "Code checkpoints" });
        await review.getByRole("button", { name: "routes.txt Preview" }).click();
        await expect(review.getByRole("region", { name: "Current file" })).toHaveJSProperty(
          "textContent",
          edited,
        );
        await expect(review.getByRole("region", { name: "After restore" })).toHaveJSProperty(
          "textContent",
          before,
        );
        if (ending === "\r\n") {
          await expect(review.getByText("Line endings · LF → CRLF")).toBeInViewport();
        } else {
          await expect(review.getByText(/Line endings/)).toHaveCount(0);
        }
        await expect(review.locator("pre *")).toHaveCount(0);
      }
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(restore).toHaveCount(0);
      expect(await readFile(file, "utf8")).toBe(edited);
      await preview.click();
      await expect(restore).toBeVisible();
      if (stale === "file") await writeFile(file, "New draft\n");
      else git("switch", "-qc", "other");
      await restore.click();
      await expect(dialog.getByRole("alert")).toContainText("file or checkout changed");
      await expect(restore).toHaveCount(0);
      expect(await readFile(file, "utf8")).toBe(stale === "file" ? "New draft\n" : edited);
      if (stale === "file") await writeFile(file, edited);
      else git("switch", "-q", "main");
      await preview.click();
      await expect(dialog.getByRole("region", { name: "After restore" })).toHaveJSProperty(
        "textContent",
        before,
      );
      await restore.click();
      await expect(page.getByText("Restored routes.txt")).toBeVisible();
      await button(second, "Restore file").click();
      await expect(second.getByRole("dialog").getByRole("alert")).toContainText("changed");
      expect(await readFile(file)).toEqual(Buffer.from(before));
      expect(await readFile(other, "utf8")).toBe("Keep this edit.\n");
    },
  );
}
