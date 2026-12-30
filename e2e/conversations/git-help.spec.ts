import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

async function conflict(root: string, tree: string) {
  await mkdir(root, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: "pipe" });
  git("init", "-qb", "main");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  git("config", "core.hooksPath", join(root, "disabled"));
  git("config", "commit.gpgSign", "false");
  const file = join(root, "garden.txt");
  async function commit(name: string) {
    await writeFile(file, name + "\n");
    git("add", "garden.txt");
    git("commit", "-qm", name);
  }
  await commit("Garden");
  git("switch", "-qc", "topic");
  await commit(tree);
  git("switch", "-q", "main");
  await commit("Park");
  expect(() => git("merge", "topic")).toThrow();
  expect(git("status", "--porcelain").trim()).toBe("UU garden.txt");
  return readFile(file, "utf8");
}

test("Git help identifies the tracked checkout in the prompt sent from a phone", async ({
  workspace,
  page: web,
  browser,
}) => {
  test.slow();
  const atlas = join(workspace.dir, "Atlas");
  const east = join(workspace.dir, "East", "Orchard");
  const west = join(workspace.dir, "West", "Orchard");
  const log = join(workspace.dir, "prompts");
  execFileSync("git", ["init", "-qb", "main", atlas], { windowsHide: true });
  const birch = await conflict(east, "Birch");
  const oak = await conflict(west, "Oak");
  const phone = await browser.newPage({
    hasTouch: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 320, height: 640 },
  });
  const { desktop, close } = await openPhone(
    {
      open: (_, options) =>
        workspace.open("suggestions.ts", { ...options, TUKI_TEST_SUGGESTIONS: log }),
    },
    phone,
  );
  try {
    async function open(root: string) {
      await web.keyboard.press("Control+o");
      const path = web.getByLabel("Folder path");
      await path.fill(root);
      await path.press("Enter");
      await expect(path).toBeHidden();
      await expect(web.locator(".center .crumb span")).toHaveText(
        root === atlas ? "Atlas" : "Orchard",
      );
    }
    await open(atlas);
    await message(web).fill("Check the garden");
    await message(web).press("Enter");
    await expect(message(web)).toHaveValue("");
    await desktop.locator(".thread-name").filter({ hasText: "Check the garden" }).click();
    await button(phone, "Threads").tap();
    await phone.locator(".phone-threads button").filter({ hasText: "Check the garden" }).tap();
    await open(east);
    await open(west);
    await web.locator(".thread-name").filter({ hasText: "Check the garden" }).click();
    await button(web, "Project actions").click();
    for (const folder of [east, west]) {
      await web.getByLabel("Repository to track").selectOption(folder);
      await button(web, "Track").click();
      await expect(web.getByRole("dialog").getByText(folder, { exact: true })).toBeVisible();
    }
    await button(web, "Close project actions").click();
    const drafts: string[] = [];
    for (const [viewer, root, tree] of [
      [desktop, east, "Birch"],
      [web, west, "Oak"],
    ] as const) {
      await message(viewer).fill("Keep my edits.");
      await expect(message(phone)).toHaveValue("Keep my edits.");
      await viewer.keyboard.press("Control+Shift+g");
      await viewer.getByLabel("Git repository folder").selectOption({ label: root });
      await button(viewer, "Repository").click();
      const dialog = viewer.getByRole("dialog", { name: "Git repository" });
      await dialog.getByRole("button", { name: /garden.txt/ }).click();
      await expect(dialog.locator(".ws-resolution")).toContainText(tree);
      await button(viewer, "Ask agent to resolve").click();
      await expect(dialog).toBeHidden();
      await expect(message(phone)).toHaveValue(/^Keep my edits\.\n\nReview the Git conflicts/);
      drafts.push(await message(phone).inputValue());
      await expect(message(viewer)).toHaveValue(drafts.at(-1)!);
      if (viewer === desktop) {
        await message(desktop).fill("");
        await expect(message(web)).toHaveValue("");
      }
    }
    const prompts = async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line).prompt);
    expect(await prompts()).toHaveLength(1);
    await button(phone, "Send message").tap();
    await expect.poll(prompts).toHaveLength(2);
    expect((await prompts())[1]).toEqual([{ type: "text", text: drafts[1] }]);
    expect(drafts[0]).toContain('"../East/Orchard"');
    expect(drafts[0]).not.toContain("West");
    expect(drafts[1]).toContain('"../West/Orchard"');
    expect(drafts[1]).not.toContain("East");
    expect(drafts.join("")).not.toContain(basename(workspace.dir));
    expect(await readFile(join(east, "garden.txt"), "utf8")).toBe(birch);
    expect(await readFile(join(west, "garden.txt"), "utf8")).toBe(oak);
    // A failed commit uses the same checkout even after the merge ends.
    await expect(message(web)).toHaveValue("");
    execFileSync("git", ["-C", west, "merge", "--abort"], { windowsHide: true });
    await mkdir(join(west, "disabled"));
    await writeFile(
      join(west, "disabled", "pre-commit"),
      "#!/bin/sh\necho 'Check tree names'\nexit 1\n",
      { mode: 0o755 },
    );
    await writeFile(join(west, "garden.txt"), "Meadow\n");
    const changes = web.getByRole("region", { name: "Git changes" });
    await changes.getByRole("button", { name: "Refresh", exact: true }).click();
    await button(web, "Stage garden.txt").click();
    await web.getByLabel("Commit message").fill("Plant trees");
    await button(web, "Commit staged").click();
    await button(web, "Confirm commit").click();
    await button(web, "Ask agent to fix").click();
    await expect(message(phone)).toHaveValue(
      /^Investigate the failed commit in .*"\.\.\/West\/Orchard"[\s\S]*Check tree names/,
    );
    await expect(web.getByLabel("Commit message")).toHaveValue("Plant trees");
    expect(await readFile(join(east, "garden.txt"), "utf8")).toBe(birch);
    expect(await prompts()).toHaveLength(2);
  } finally {
    await phone.close();
    await close();
  }
});
