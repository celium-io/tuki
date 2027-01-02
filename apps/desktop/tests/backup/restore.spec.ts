import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect, _electron as electron } from "@playwright/test";
import { type Native } from "@tuki/client/shared/view";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { workspaceWindow } from "../../../../e2e/fixtures/desktop-window.ts";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";

test("a rejected daily backup change shows one warning and clears on retry", async ({
  desktop: { page, button, root },
}) => {
  await button("Settings").click();
  await button("Backups & reset").click();
  const daily = page.getByRole("checkbox", { name: /Daily local backup/ });
  await expect(daily).toBeEnabled();
  const preference = join(root, ".profile", "daily-backup");
  await mkdir(preference);
  await daily.click();
  await expect(daily).toBeEnabled();
  await expect(daily).not.toBeChecked();
  await expect(page.getByRole("alert")).toHaveText(/cannot access the daily backup preference/);
  await rm(preference, { recursive: true });
  await daily.click();
  await expect(daily).toBeChecked();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button("Settings")).toHaveAccessibleDescription("");
});

test("a dismissed backup warning stays quiet until the next failure after recovery", async ({
  desktop: { page, root, button },
}) => {
  const folder = join(root, ".profile", "backups");
  await mkdir(folder, { recursive: true });
  const path = join(folder, new Date().toISOString().slice(0, 10) + ".tuki");
  await writeFile(path, "damaged");
  const settings = button("Settings");
  const backups = button("Backups & reset");
  const daily = page.getByRole("checkbox", { name: /Daily local backup/ });
  const warning = page.getByRole("alert").filter({ hasText: "Daily backup failed" });
  await settings.click();
  await backups.click();
  await daily.click();
  await expect(warning).toBeVisible();
  await page.keyboard.press("Escape");
  await warning.getByRole("button", { name: "Dismiss backup warning" }).press("Enter");
  await expect(settings).toHaveAccessibleDescription("");
  await expect(warning).toHaveCount(0);
  await page.reload();
  await settings.click();
  await expect(backups).toHaveAccessibleDescription("Unresolved warning");
  await backups.click();
  await expect(daily).toBeChecked();
  await expect(warning).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(warning).toHaveCount(0);
  await expect(settings).toHaveAccessibleDescription("");
  await settings.click();
  await backups.click();
  await expect(daily).toBeChecked();
  await daily.click();
  await expect(daily).not.toBeChecked();
  await expect(warning).toHaveCount(0);
  await daily.click();
  await expect(daily).toBeChecked();
  await expect(warning).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveAccessibleDescription("1 unacknowledged warning");
  await expect(warning).toBeVisible();
  expect(await readFile(path, "utf8")).toBe("damaged");
});

test("backup review, daily copies and an isolated restore through native dialogs", async ({
  desktop: { page, app, root, workspace, button, prompt, send },
}) => {
  await send("snapshot history");
  await expect(page.getByText("Received: snapshot history")).toBeVisible();
  await prompt().fill("captured draft");
  const file = join(root, "manual.tuki");
  await app.evaluate(
    ({ dialog }, { file, root }) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      dialog.showOpenDialog = async (_win, opts?: Electron.OpenDialogOptions) => ({
        canceled: false,
        filePaths: [opts?.properties?.includes("openFile") ? file : root],
      });
    },
    { file, root },
  );
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await button("Export backup").click();
  await expect(page.getByText("Backup saved to " + file)).toBeVisible();
  const bytes = await readFile(file, "utf8");
  expect(bytes).toContain("captured draft");
  await button("Export backup").click();
  await expect(page.getByText("Backup saved to " + file)).toBeVisible();
  await expect.poll(() => readFile(file, "utf8")).not.toBe(bytes);
  const daily = page.getByRole("checkbox", { name: /Daily local backup/ });
  await expect(daily).not.toBeChecked();
  await daily.click();
  await expect(daily).toBeChecked();
  const today = join(root, ".profile", "backups", new Date().toISOString().slice(0, 10) + ".tuki");
  const first = await readFile(today, "utf8");
  expect(first).toContain("snapshot history");
  await page.reload();
  await expect(prompt()).toHaveValue("captured draft");
  await prompt().fill("newer draft");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await expect(daily).toBeChecked();
  expect(await readFile(today, "utf8")).toBe(first);
  await page.keyboard.press("Escape");
  await writeFile(today, "damaged");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Daily backup failed");
  await expect(page.getByText(/Last saved to/)).toHaveCount(0);
  expect(await readFile(today, "utf8")).toBe("damaged");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alert")).toContainText("Daily backup failed");
  await page.reload();
  const warning = page.getByRole("alert").filter({ hasText: "Daily backup failed" });
  await expect(warning).toBeVisible();
  await expect(button("Settings")).toHaveAccessibleDescription("1 unacknowledged warning");
  await rm(today);
  await warning.getByRole("link", { name: "Backups & reset" }).click();
  await expect(daily).toBeChecked();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const replacement = await readFile(today, "utf8");
  expect(replacement).toContain("newer draft");
  await daily.click();
  await expect(daily).not.toBeChecked();
  expect(await readFile(today, "utf8")).toBe(replacement);
  await page.keyboard.press("Escape");
  await expect(prompt()).toHaveValue("newer draft");
  await expect(warning).toHaveCount(0);
  await expect(button("Settings")).toHaveAccessibleDescription("");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await button("Review backup").click();
  const summary = page.locator(".backup-summary");
  await expect(summary.getByText("1 thread", { exact: true })).toBeVisible();
  await expect(summary.getByText("0 queued", { exact: true })).toBeVisible();
  await button("Cancel").click();
  await expect(button("Restore to new profile")).toHaveCount(0);
  await button("Review backup").click();
  await expect(button("Restore to new profile")).toBeVisible();
  await writeFile(file, bytes.slice(0, -2));
  await button("Restore to new profile").click();
  await expect(page.getByRole("alert")).toContainText("damaged or incomplete");
  await expect(button("Open restored profile")).toHaveCount(0);
  await writeFile(file, bytes);
  await button("Review backup").click();
  const restore = await app.evaluateHandle(({ dialog }) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const choose = dialog.showOpenDialog;
    dialog.showOpenDialog = new Proxy(choose, {
      async apply(target, self, args: Parameters<typeof choose>) {
        await promise;
        return Reflect.apply(target, self, args);
      },
    });
    return { finish: resolve };
  });
  await button("Restore to new profile").click();
  await expect(page.getByRole("status").filter({ hasText: "Restoring" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt()).toBeVisible();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await restore.evaluate((gate) => gate.finish());
  await restore.dispose();
  await expect(button("Open restored profile")).toBeVisible();
  const profile = await page.locator(".backup-review code").first().innerText();
  await expect(
    page.evaluate(() =>
      (window as typeof window & { desktop: Native }).desktop.backups!.open("stale"),
    ),
  ).rejects.toThrow(/Restore a backup first/);
  // Force a real spawn failure without leaving a detached Electron process.
  const executable = await app.evaluate(
    (_, missing) => {
      const original = process.execPath;
      process.execPath = missing;
      return original;
    },
    join(root, "missing-electron"),
  );
  try {
    await button("Open restored profile").click();
    await expect(page.getByRole("alert")).toHaveText("Could not open the restored profile.");
    await expect(button("Open restored profile")).toBeEnabled();
  } finally {
    await app.evaluate((_, original) => {
      process.execPath = original;
    }, executable);
  }
  await page.reload();
  await expect(prompt()).toBeVisible();
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await expect(page.locator(".backup-review code").first()).toHaveText(profile);
  await expect(button("Open restored profile")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(prompt()).toHaveValue("newer draft");
  const env: Record<string, string> = {
    ...process.env,
    TUKI_WORKSPACE: workspace,
    TUKI_DATA_DIR: profile,
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const copy = await electron.launch(desktopOptions(env));
  try {
    const viewer = await workspaceWindow(copy);
    await expect(viewer.getByText("Received: snapshot history")).toBeVisible();
    await expect(viewer.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "captured draft",
    );
    await viewer.keyboard.press("Control+,");
    await viewer.getByRole("button", { name: "Backups & reset", exact: true }).click();
    await expect(viewer.getByRole("checkbox", { name: /Daily local backup/ })).not.toBeChecked();
    await viewer.keyboard.press("Escape");
    await viewer.getByRole("button", { name: "Open thread sidebar" }).click();
    await expect(viewer.getByLabel("Workspace tools for this session")).toBeDisabled();
  } finally {
    await copy.close();
  }
});
