import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const editor = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const row = (page: Page, text: string) => page.locator(".message.user").filter({ hasText: text });
const file = (page: Page) => page.getByRole("button", { name: "Remove image, map.png" });

async function send(page: Page, text: string, n: number) {
  await editor(page).fill(text);
  if (n === 3) {
    await page.locator('input[type="file"]').setInputFiles({
      name: "map.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(file(page)).toBeVisible();
  }
  await editor(page).press("Enter");
  await expect(page.getByText("Reply " + n, { exact: true })).toBeVisible();
  await expect(editor(page)).toHaveValue("");
}

test("Edit from here restores a prompt and its file in both viewers without sending", async ({
  page,
  workspace,
}) => {
  const log = join(workspace.dir, "requests");
  await writeFile(log + ".points", "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  const prompts = [
    "Choose a trail",
    "Find a campsite",
    "Check the map",
    "Pack lunch",
    "Plan the return",
  ];
  for (const [i, text] of prompts.entries()) await send(page, text, i + 1);
  const edit = row(page, "Check the map").getByRole("button", { name: "Edit from here" });
  const modal = page.getByRole("dialog", { name: "Edit from here?" });
  await edit.focus();
  await edit.press("Enter");
  await expect(modal).toContainText("2 later prompts");
  await expect(modal).toContainText("map.png");
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await expect(desktop.locator(".message.user")).toHaveCount(5);
  await edit.click();
  await modal.getByRole("button", { name: "Edit from here" }).click();
  for (const viewer of [page, desktop]) {
    await expect(viewer.locator(".message.user .bubble")).toHaveText(prompts.slice(0, 2));
    await expect(viewer.locator(".message.agent")).toHaveCount(2);
    await expect(editor(viewer)).toHaveValue("Check the map");
    await expect(file(viewer)).toBeVisible();
  }
  expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(5);
});

test("a fork-only agent leaves the original conversation and draft open in the other viewer", async ({
  page,
  workspace,
}) => {
  const log = join(workspace.dir, "requests");
  await writeFile(log + ".points", "");
  await writeFile(log + ".fork-only", "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  await send(page, "Compare routes", 1);
  await editor(desktop).fill("Keep this draft");
  await expect(editor(page)).toHaveValue("Keep this draft");
  const source = row(page, "Compare routes");
  await page.setViewportSize({ width: 1190, height: 900 });
  await page.keyboard.press("Control+Shift+g");
  await expect(page.getByRole("button", { name: "Add tab", exact: true })).toBeVisible();
  const fork = source.getByRole("button", { name: "Fork from here" });
  await fork.focus();
  await expect(fork).toBeInViewport();
  await expect
    .poll(() => source.evaluate((el) => el.closest(".center")!.clientWidth))
    .toBeLessThan(680);
  await expect(source.locator(".message-meta")).toBeVisible();
  expect(
    await source.locator(".message-meta").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.keyboard.press("Control+Shift+g");
  await page.setViewportSize({ width: 320, height: 620 });
  await expect(source.getByRole("button", { name: "Edit from here" })).toHaveCount(0);
  await source.getByRole("button", { name: "Fork from here" }).click();
  const dialog = page.getByRole("dialog", { name: "Fork from here?" });
  await expect(dialog).toContainText("The original thread stays unchanged");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Fork from here" }).click();
  await expect(editor(page)).toHaveValue("Compare routes");
  await expect(editor(desktop)).toHaveValue("Keep this draft");
  await expect(row(desktop, "Compare routes")).toBeVisible();
  await expect
    .poll(async () => JSON.parse(await readFile(log + ".forks", "utf8").catch(() => "{}")).cursorId)
    .toBe("before-1");
  expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(1);
});

test("Fork instead reviews the branch and commit before opening a separate checkout", async ({
  workspace,
}) => {
  const log = join(workspace.dir, "requests");
  await writeFile(log + ".points", "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  const root = join(workspace.dir, "trails");
  await mkdir(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git("config", "core.hooksPath", join(root, "disabled"));
  git(
    "-c",
    "user.name=Trail team",
    "-c",
    "user.email=team@example.com",
    "commit",
    "--no-gpg-sign",
    "--allow-empty",
    "-qm",
    "trail",
  );
  await desktop.evaluate((root) => window.tuki.remote.request({ type: "addRoot", root }), root);
  await expect(desktop.locator(".center .crumb span").first()).toHaveAttribute("title", root);
  await send(desktop, "Compare the trails", 1);
  await row(desktop, "Compare the trails").getByRole("button", { name: "Edit from here" }).click();
  const dialog = desktop.getByRole("dialog");
  await dialog.getByRole("button", { name: "Fork instead" }).click();
  await expect(dialog.getByLabel("Fork location")).toBeFocused();
  await dialog.getByLabel("Fork location").selectOption("worktree");
  const fork = dialog.getByRole("button", { name: "Fork from here" });
  await expect(fork).toBeDisabled();
  await expect(dialog.getByLabel("Start from")).toContainText(git("rev-parse", "HEAD").slice(0, 8));
  await dialog.getByLabel("New branch").fill("trail-review");
  await fork.click();
  await expect(editor(desktop)).toHaveValue("Compare the trails", { timeout: 20000 });
  await expect(desktop.locator(".center .crumb span").first()).not.toHaveAttribute("title", root);
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("rev-parse", "trail-review")).toBe(git("rev-parse", "main"));
  expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(1);
});
