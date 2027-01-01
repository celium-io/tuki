import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function exportMarkdown(page: Page) {
  await page.getByRole("button", { name: "Thread menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export Markdown" }).click();
}

test("only a completed Markdown save clears the export warning", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Review the orchard plan");
  await message.press("Enter");
  await expect(web.getByText("Received: Review the orchard plan", { exact: true })).toBeVisible();
  await expect(message).toHaveValue("");
  const download = web.waitForEvent("download");
  await exportMarkdown(web);
  const expected = await readFile(await (await download).path());
  expect(expected.toString()).toContain("Received: Review the orchard plan");

  const missing = join(workspace.dir, "missing", "orchard.md");
  const canceled = join(workspace.dir, "canceled.md");
  const saved = join(workspace.dir, "orchard.md");
  const choose = async (filePath: string, canceled = false) => {
    await workspace.application.evaluate(
      ({ dialog }, result) => {
        dialog.showSaveDialog = async () => result;
      },
      { filePath, canceled },
    );
  };
  const alerts = desktop.getByRole("alert");
  const nativeSave = () => desktop.evaluate(() => window.tuki.exportThread("Orchard"));
  const warning =
    "Couldn’t save the Markdown file. Choose a folder you can write to and try again.";
  await choose(canceled, true);
  await exportMarkdown(desktop);
  expect(await nativeSave()).toBe("canceled");
  await expect(alerts).toHaveCount(0);
  await choose(missing);
  await exportMarkdown(desktop);
  await expect(alerts).toHaveText(warning);
  expect(await nativeSave()).toBe("failed");
  await expect(readFile(missing)).rejects.toMatchObject({ code: "ENOENT" });
  await choose(canceled, true);
  await exportMarkdown(desktop);
  await expect(alerts).toHaveText(warning);
  await choose("");
  await exportMarkdown(desktop);
  expect(await nativeSave()).toBe("failed");
  await expect(alerts).toHaveText(warning);
  await alerts.getByRole("button", { name: "Dismiss export warning" }).click();
  await expect(alerts).toHaveCount(0);

  await workspace.application.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => {
      throw new Error("Internal dialog error");
    };
    dialog.showOpenDialog = async () => {
      throw new Error("Project picker unavailable");
    };
  });
  await desktop.keyboard.press("ControlOrMeta+o");
  const other = alerts.filter({ hasText: "Project picker unavailable" });
  await expect(other).toBeVisible();
  await exportMarkdown(desktop);
  expect(await nativeSave()).toBe("failed");
  const failure = alerts.filter({ hasText: warning });
  await expect(failure).toBeVisible();
  await expect(other).toBeVisible();

  await choose(saved);
  await desktop.keyboard.press("ControlOrMeta+k");
  const search = desktop.locator(".palette").getByRole("combobox");
  await search.fill("Export Markdown");
  await search.press("Enter");
  await expect(failure).toHaveCount(0);
  await expect(other).toBeVisible();
  expect(await readFile(saved)).toEqual(expected);
  await expect(readFile(canceled)).rejects.toMatchObject({ code: "ENOENT" });
});
