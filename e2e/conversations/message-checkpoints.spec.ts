import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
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
  await page.setViewportSize({ width: 320, height: 620 });
  const source = row(page, "Compare routes");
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
