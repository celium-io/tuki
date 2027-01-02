import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { _electron as electron, expect, test } from "@playwright/test";
import { workspaceWindow } from "../../../../e2e/fixtures/desktop-window.ts";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";

test("desktop startup follows the workspace past a closing progress window", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "startup-"));
  const entry = join(root.path, "main.cjs");
  const renderer = join(root.path, "renderer", "index.html");
  await mkdir(join(root.path, "renderer"));
  await writeFile(renderer, "<dialog open>Context Unifier</dialog>");
  await writeFile(
    entry,
    `
    const { app, BrowserWindow } = require("electron");
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    app.on("window-all-closed", () => {});
    app.whenReady().then(() => {
      const progress = new BrowserWindow({ show: false, focusable: false });
      progress.loadURL("data:text/html,Opening your conversations<progress></progress>");
    });
    `,
  );
  const launch = desktopOptions({
    ...process.env,
    TUKI_WORKSPACE: root.path,
    TUKI_DATA_DIR: join(root.path, "profile"),
  });
  delete launch.env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ ...launch, args: [launch.args[0]!, entry] });
  try {
    const progress = await app.firstWindow();
    await expect(progress.getByRole("progressbar")).toBeAttached();
    const opening = workspaceWindow(app);
    const created = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.destroy();
      return new BrowserWindow({ show: false, focusable: false }).loadURL(
        "data:text/html,<title>Tuki</title>",
      );
    });
    const workspace = await created;
    await workspace.goto(pathToFileURL(renderer).href + "#review");
    expect(await opening).toBe(workspace);
    await expect(workspace.getByRole("dialog")).toHaveText("Context Unifier");
    expect(await workspaceWindow(app)).toBe(workspace);
    const unrelated = join(root.path, "index.html");
    await writeFile(unrelated, "<title>Tuki</title>");
    await workspace.goto(pathToFileURL(unrelated).href);
    await assert.rejects(workspaceWindow(app, 250), /Waiting for the Tuki workspace renderer/);
  } finally {
    await app.close();
  }
  await assert.rejects(workspaceWindow(app, 1000), /Electron closed/);
});
