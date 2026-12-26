import { expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("web retries a quoted project path and desktop retains its native picker", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const root = join(workspace.dir, "Trail maps");
  const quoted = '"' + root + '"';
  const dialog = page.getByRole("dialog", { name: "Open project" });
  await page.keyboard.press("Control+o");
  const path = dialog.getByLabel("Folder path");
  await expect(path).toBeFocused();
  await path.fill(quoted);
  await path.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("existing absolute directory");
  await expect(path).toHaveValue(quoted);
  await expect(desktop.getByText("Trail maps", { exact: true })).toHaveCount(0);
  await mkdir(root);
  await dialog.getByRole("button", { name: "Open project" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".center .crumb span")).toHaveText("Trail maps");
  await expect(
    page.getByRole("alert").filter({ hasText: "existing absolute directory" }),
  ).toHaveCount(0);
  await expect(desktop.getByText("Trail maps", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Open project", exact: true }).click();
  await expect(path).toHaveValue("");
  await path.fill(workspace.dir);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".center .crumb span")).toHaveText("Trail maps");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Open project");
  await page.getByRole("option", { name: /Open project/ }).click();
  await expect(path).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  async function choose(folder: string) {
    await workspace.application.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, folder);
    await desktop.getByRole("button", { name: "Open project", exact: true }).click();
  }
  const error = desktop.getByRole("alert").filter({ hasText: "Missing" });
  await choose(join(workspace.dir, "Missing"));
  await expect(error).toBeVisible();
  await choose(root);
  await expect(desktop.locator(".center .crumb span")).toHaveText("Trail maps");
  await expect(error).toHaveCount(0);
});
