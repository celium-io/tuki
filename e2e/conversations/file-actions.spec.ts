import { expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ separateProject: true });

test("project actions reveal the authorized path and reference the original file once", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const name = "Trail notes 40.md";
  const path = join(workspace.dir, name);
  const text =
    "# Trail map\n\n![Remote](https://images.example.test/blocked.png)" +
    "\n".repeat(37) +
    "Waypoint forty";
  await writeFile(path, text);
  await workspace.application.evaluate(({ shell }) => {
    shell.showItemInFolder = (target) => {
      Object.assign(globalThis, { revealedFile: target });
    };
  });
  const menu = "File actions for " + name;
  for (const client of [desktop, page]) {
    await client.getByRole("button", { name: "Files", exact: true }).click();
    const action = client.getByRole("button", { name: menu, exact: true });
    await action.click();
    const reveal = client.getByRole("menuitem", { name: /Show in (Explorer|Finder|file manager)/ });
    if (client === desktop) {
      await reveal.click();
      await expect
        .poll(() => workspace.application.evaluate(() => Reflect.get(globalThis, "revealedFile")))
        .toBe(path);
      await action.click();
      await client.getByRole("menuitem", { name: "Attach", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        '@"' + name + '" ',
      );
    } else {
      await expect(reveal).toHaveCount(0);
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("menuitem", { name: "Download", exact: true }).click(),
      ]);
      expect(await readFile(await file.path(), "utf8")).toBe(text);
    }
    let requests = 0;
    await client.route("https://images.example.test/**", (route) => {
      requests++;
      return route.abort();
    });
    await client.getByTitle(name, { exact: true }).click();
    const files = client.getByRole("region", { name: "Project files" });
    await files.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(files.getByRole("heading", { name: "Trail map" })).toBeVisible();
    await expect(files.locator("img")).toHaveCount(0);
    await files.getByRole("button", { name: "View source", exact: true }).click();
    await expect(files.getByLabel("File contents", { exact: true })).toContainText("blocked.png");
    expect(requests).toBe(0);
    if (client === desktop) {
      // Intercept the two native editor calls inside this disposable window. Never start a user's editor.
      await workspace.application.evaluate(({ BrowserWindow }) => {
        const { ipc } = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().startsWith("file:"),
        )!.webContents;
        ipc.removeHandler("files:editors");
        ipc.removeHandler("files:open");
        ipc.handle("files:editors", () => ["VS Code"]);
        ipc.handle("files:open", (_event, request) => {
          Object.assign(globalThis, { editorRequest: request });
        });
      });
      await files.getByLabel("File contents", { exact: true }).focus();
      await client.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
      await action.click();
      await client
        .getByRole("menuitem", { name: "Open in VS Code at line 40", exact: true })
        .click();
      await expect
        .poll(() => workspace.application.evaluate(() => Reflect.get(globalThis, "editorRequest")))
        .toMatchObject({ action: "VS Code", path: name, line: 40 });
    }
  }
});

test("a refreshed Markdown selection must be reviewed before it reaches a draft", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const name = "Map.md";
  const path = join(workspace.dir, name);
  await writeFile(path, "# Old trail");
  await desktop.getByRole("button", { name: "Files", exact: true }).click();
  const files = desktop.getByRole("region", { name: "Project files" });
  await files.getByTitle(name, { exact: true }).click();
  await files.getByRole("button", { name: "Preview", exact: true }).click();
  await files
    .getByRole("heading", { name: "Old trail" })
    .evaluate((el) => window.getSelection()!.selectAllChildren(el));
  await files.getByRole("button", { name: "Comment on selection" }).click();
  const note = files.getByLabel("Document comment");
  await note.fill("Verify this name");
  await writeFile(path, "# New trail");
  await files.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(files.getByRole("heading", { name: "New trail" })).toBeVisible();
  await files.getByRole("button", { name: "Add to draft", exact: true }).click();
  await expect(files.getByText(/document changed/i)).toBeVisible();
  await expect(note).toHaveValue("Verify this name");
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
});
