import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { desktopOptions, test as scripted } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

scripted(
  "startup opens an accessible context review over Settings only once",
  async ({ workspace }) => {
    const home = join(workspace.dir, "Sample home");
    await mkdir(home);
    const page = await workspace.open("capabilities.ts", {
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
    });
    await page.evaluate(() => history.replaceState(history.state, "", "#review-contexts"));
    await page.reload();
    const review = page.getByRole("dialog", { name: "Context Unifier" });
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(review.getByText("Off", { exact: true })).toBeVisible();
    await expect(settings).toHaveCount(0);
    await review.getByRole("button", { name: "Close review" }).click();
    await expect(settings.getByRole("button", { name: "Review contexts" })).toBeFocused();
    await settings.getByRole("button", { name: "Close settings" }).click();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await expect(review).toHaveCount(0);
  },
);

scripted(
  "acknowledging one warning preserves the other and both recovery paths",
  async ({ workspace, page: web }) => {
    const profile = join(workspace.dir, "profile");
    const folder = join(profile, "backups");
    await mkdir(folder, { recursive: true });
    await writeFile(join(profile, "daily-backup"), "on");
    await writeFile(join(folder, new Date().toISOString().slice(0, 10) + ".tuki"), "damaged");
    const config = { TUKI_REMOTE_ORIGIN: "https://desk.example/", TUKI_REMOTE_PORT: "39141" };
    const page = await workspace.open("agent.ts", config);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const settings = button("Settings");
    await expect(settings).toHaveAccessibleDescription("2 unacknowledged warnings");
    await expect(settings.locator(".warning-count")).toHaveText("2");
    await expect(
      web.getByRole("button", { name: "Settings", exact: true }),
    ).toHaveAccessibleDescription("");
    await page.getByText("2 warnings", { exact: true }).click();
    await expect(page.getByRole("link", { name: "Clients" })).toBeVisible();
    await page.locator(".workspace-warnings").screenshot({
      path: scripted.info().outputPath("daily-warnings.png"),
      style: ".workspace-warnings { max-width: 539px; }",
    });
    await button("Dismiss phone access warning").click();
    await expect(button("Dismiss backup warning")).toBeFocused();
    await expect(settings).toHaveAccessibleDescription("1 unacknowledged warning");
    await expect(settings.locator(".warning-count")).toHaveText("1");
    await page.evaluate(async (root) => {
      const threadId = await window.tuki.remote.request({
        type: "newThread",
        root,
        provider: null,
        draft: "Check the garden",
        parentId: null,
      });
      await window.tuki.remote.request({
        type: "thread",
        threadId,
        action: { type: "selectThread" },
      });
    }, workspace.dir);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "Check the garden",
    );
    await expect(button("Dismiss phone access warning")).toHaveCount(0);
    await expect(button("Dismiss backup warning")).toBeVisible();
    await page.reload();
    await expect(button("Dismiss backup warning")).toBeVisible();
    await expect(settings).toHaveAccessibleDescription("1 unacknowledged warning");
    await settings.click();
    await expect(button("Clients")).toHaveAccessibleDescription("Unresolved warning");
    await button("Clients").click();
    await expect(page.getByRole("alert")).toContainText("HTTPS address");
    await expect(button("Pair a phone")).toHaveCount(0);
    await expect(button("Pair web browser")).toHaveCount(0);
    await expect(button("Pair local browser")).toBeEnabled();
    await button("Backups & reset").click();
    await button("Dismiss from chat").click();
    await expect(page.getByRole("alert")).toContainText("Daily backup failed");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveAccessibleDescription("");
    await expect(settings.locator(".warning-count")).toHaveCount(0);
    await expect(page.locator(".workspace-warning")).toHaveCount(0);
    await workspace.close();
    const reopened = await workspace.open("agent.ts", config);
    await reopened.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(
      reopened.getByRole("button", { name: "Backups & reset" }),
    ).toHaveAccessibleDescription("Unresolved warning");
    await reopened.keyboard.press("Escape");
    await expect(reopened.locator(".workspace-warning")).toHaveCount(0);
  },
);

scripted(
  "a failed phone setup links to recovery steps and clears after restart",
  async ({ workspace, page: web }) => {
    const page = await workspace.open("agent.ts", {
      TUKI_REMOTE_ORIGIN: "https://desk.example/",
      TUKI_REMOTE_PORT: "39141",
    });
    const notice = page.getByRole("link", { name: "Clients" });
    await expect(notice).toBeVisible();
    await expect(page.getByText(/TUKI_REMOTE_|HTTPS address/)).toHaveCount(0);
    await expect(web.getByText(/Phone access|TUKI_REMOTE_/)).toHaveCount(0);
    await notice.click();
    const phones = page
      .locator(".prefs-section")
      .filter({ has: page.getByRole("heading", { name: "This computer" }) });
    await expect(phones.getByRole("alert")).toContainText("HTTPS address");
    await expect(phones.getByRole("button", { name: "Pair a phone" })).toHaveCount(0);
    await expect(phones.getByRole("button", { name: "Pair web browser" })).toHaveCount(0);
    await phones.getByRole("button", { name: "Pair local browser" }).click();
    await expect(phones.getByRole("button", { name: "Copy private link" })).toBeEnabled();
    await workspace.close();
    const reopened = await workspace.open("agent.ts", {
      TUKI_REMOTE_ORIGIN: " ",
      TUKI_REMOTE_PORT: " ",
    });
    const settings = reopened.getByRole("button", { name: "Settings", exact: true });
    await expect(settings).toBeVisible();
    await expect(reopened.getByRole("link", { name: "Clients" })).toHaveCount(0);
    await expect(reopened.getByText(/Phone access|TUKI_REMOTE_/)).toHaveCount(0);
    await settings.click();
    const clients = reopened.getByRole("button", { name: "Clients", exact: true });
    await expect(clients).toHaveAccessibleDescription("");
    await clients.click();
    await expect(reopened.getByText("Remote access off", { exact: true })).toBeVisible();
    await expect(reopened.getByRole("button", { name: "Pair local browser" })).toBeEnabled();
    await expect(reopened.getByRole("button", { name: "Copy private link" })).toHaveCount(0);
    if (process.platform !== "darwin") {
      await workspace.application.evaluate(({ BrowserWindow }) => {
        setImmediate(() => BrowserWindow.getAllWindows()[0]!.close());
      });
      await expect.poll(() => reopened.isClosed()).toBe(true);
    }
  },
);

test("closing while an agent runs offers a safe default and stops only after confirmation", async ({
  desktop: { page, app, send, root },
}) => {
  test.skip(process.platform === "darwin", "Closing a macOS window keeps the host alive.");
  await app.evaluate(({ dialog }) => {
    const calls: Electron.MessageBoxOptions[] = [];
    Reflect.set(globalThis, "closeCalls", calls);
    dialog.showMessageBox = (async (...args: unknown[]) => {
      calls.push(args.at(-1) as Electron.MessageBoxOptions);
      return { response: calls.length === 1 ? 0 : 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  await send("hold command");
  await expect(page.locator(".tool .spin")).toBeVisible();
  const close = () =>
    app.evaluate(({ BrowserWindow }) => {
      setImmediate(() => BrowserWindow.getAllWindows()[0]!.close());
    });
  await close();
  await expect
    .poll(() =>
      app.evaluate(() => {
        const calls = Reflect.get(globalThis, "closeCalls") as Electron.MessageBoxOptions[];
        return calls.map(({ buttons, defaultId, cancelId }) => ({ buttons, defaultId, cancelId }));
      }),
    )
    .toEqual([{ buttons: ["Keep working", "Stop work and quit"], defaultId: 0, cancelId: 0 }]);
  await expect(page.locator(".tool .spin")).toBeVisible();
  await close();
  await expect.poll(() => existsSync(join(root, ".profile", "running.json"))).toBe(false);
});

for (const reason of ["idle", "shutdown", "quit"] as const) {
  test(
    "the desktop skips close confirmation on " + reason,
    async ({ desktop: { page, app, send, root } }) => {
      test.skip(process.platform === "darwin", "Closing a macOS window keeps the host alive.");
      const signal = join(root, "unexpected-confirmation");
      if (reason !== "idle") {
        await send("hold command");
        await expect(page.locator(".tool .spin")).toBeVisible();
      }
      await app.evaluate(
        ({ app, BrowserWindow, dialog, powerMonitor }, { signal, reason }) => {
          dialog.showMessageBox = (async () => {
            process.getBuiltinModule("fs").writeFileSync(signal, "shown");
            return { response: 0, checkboxChecked: false };
          }) as typeof dialog.showMessageBox;
          setImmediate(() => {
            if (reason === "quit") return app.quit();
            if (reason === "shutdown") powerMonitor.emit("shutdown");
            BrowserWindow.getAllWindows()[0]!.close();
          });
        },
        { signal, reason },
      );
      await expect.poll(() => existsSync(join(root, ".profile", "running.json"))).toBe(false);
      expect(existsSync(signal)).toBe(false);
    },
  );
}

test("the window survives repeated server exits and Retry reconnects without losing the draft", async ({
  desktop: { page, app, root, prompt, send },
}) => {
  const profile = join(root, ".profile");
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(profile);
  const pid = async () => JSON.parse(await readFile(join(profile, "running.json"), "utf8")).pid;
  const first = await pid();
  await prompt().fill("Keep this draft");
  const retry = join(root, "retry");
  await app.evaluate(({ dialog }, retry) => {
    const fs = process.getBuiltinModule("fs");
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      fs.writeFileSync(retry, JSON.stringify(options.buttons));
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, retry);
  process.kill(first, "SIGKILL");
  await expect.poll(async () => await pid().catch(() => first)).not.toBe(first);
  const second = await pid();
  process.kill(second, "SIGKILL");
  await expect.poll(() => existsSync(retry)).toBe(true);
  expect(JSON.parse(await readFile(retry, "utf8"))).toEqual(["Retry", "Quit Tuki"]);
  await expect.poll(async () => await pid().catch(() => second)).not.toBe(second);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.tuki.projects().then(
          () => true,
          () => false,
        ),
      ),
    )
    .toBe(true);
  await expect(prompt()).toHaveValue("Keep this draft");
  await send("Once after reconnect");
  await expect(page.getByText("Received: Once after reconnect", { exact: true })).toBeVisible();
  await expect(page.locator(".message.user .bubble")).toHaveText(["Once after reconnect"]);
});

for (const fails of [false, true]) {
  test(`quit during a server restart that ${fails ? "fails" : "succeeds"}`, async ({
    desktop: { app, root, closeApp },
  }) => {
    const descriptor = join(root, ".profile", "running.json");
    const { pid } = JSON.parse(await readFile(descriptor, "utf8"));
    const dialogShown = join(root, "startup-error");
    const replacement = join(root, "restart-result");
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(join(root, ".profile"));
    await app.evaluate(
      async ({ app, dialog }, { pid, fails, dialogShown, replacement }) => {
        const fs = process.getBuiltinModule("fs");
        dialog.showErrorBox = () => fs.writeFileSync(dialogShown, "shown");
        if (fails) process.env.TUKI_SERVER_BIN = dialogShown + ".missing";
        // Check the actual replacement process. A cached source path would
        // otherwise make both tests exercise a successful restart.
        const cp = process.getBuiltinModule("child_process");
        cp.spawn = new Proxy(cp.spawn, {
          apply(spawn, self, args: Parameters<typeof cp.spawn>) {
            const child = Reflect.apply(spawn, self, args);
            if (Array.isArray(args[1]) && args[1].includes("--exit-on-stdin-eof")) {
              child.once("spawn", () => fs.writeFileSync(replacement, "started"));
              child.once("error", (error: NodeJS.ErrnoException) =>
                fs.writeFileSync(replacement, error.code ?? error.message),
              );
            }
            return child;
          },
        });
        // Hold the replacement's profile lookup until the first quit request.
        const read = fs.promises.readFile;
        await new Promise<void>((restarting) => {
          fs.promises.readFile = new Proxy(read, {
            async apply(target, self, args: Parameters<typeof read>) {
              if (String(args[0]).endsWith("running.json")) {
                fs.promises.readFile = read;
                restarting();
                await new Promise((resume) => app.once("will-quit", resume));
              }
              return Reflect.apply(target, self, args);
            },
          });
          process.kill(pid, "SIGKILL");
        });
      },
      { pid, fails, dialogShown, replacement },
    );
    await closeApp();
    expect(await readFile(replacement, "utf8")).toBe(fails ? "ENOENT" : "started");
    expect(existsSync(dialogShown), "Unexpected startup dialog during quit").toBe(false);
    if (!fails) expect(existsSync(descriptor), "Replacement server still running").toBe(false);
  });
}

for (const automatic of [true, false]) {
  test(
    "relaunch after closing a running turn " +
      (automatic ? "continues automatically" : "offers manual resume"),
    async ({ desktop: { page, button, send, relaunch } }) => {
      if (!automatic) {
        await page.keyboard.press("Control+Comma");
        await page.getByRole("button", { name: "Threads", exact: true }).click();
        await page.locator("#auto-resume").click();
        await expect(page.locator("#auto-resume")).not.toBeChecked();
        await page.keyboard.press("Escape");
      }
      await send("approval");
      await expect(button("Allow once")).toBeVisible();
      page = await relaunch();
      const resume = button("Resume interrupted turn");
      if (!automatic) {
        await expect(resume).toBeEnabled();
        await expect(page.locator(".message.user")).toHaveCount(1);
        await resume.click();
      }
      await expect(page.locator(".message.agent").last()).toContainText(
        "Received: The previous turn was interrupted.",
      );
      await expect(page.getByText("Tuki requested a continuation")).toBeVisible();
      await expect(resume).toHaveCount(0);
      await expect(button("Allow once")).toHaveCount(0);
      await expect(page.locator(".message.user")).toHaveCount(2);
    },
  );
}

test("a second launch signals the matching profile without opening another window", async ({
  desktop: { app, root, workspace },
}) => {
  const profile = join(root, ".profile");
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(profile);
  const signal = join(root, "second");
  await app.evaluate(({ app }, path) => {
    app.once("second-instance", () =>
      process.getBuiltinModule("fs").writeFileSync(path, "received"),
    );
  }, signal);
  const opts = desktopOptions({
    ...process.env,
    TUKI_WORKSPACE: workspace,
    TUKI_DATA_DIR: profile,
    TUKI_BACKGROUND_WINDOW: "1",
  });
  delete opts.env.ELECTRON_RUN_AS_NODE;
  delete opts.env.ELECTRON_RENDERER_URL;
  const second = spawn(opts.executablePath, opts.args, {
    cwd: opts.cwd,
    env: opts.env,
    windowsHide: true,
    stdio: "ignore",
  });
  try {
    await expect.poll(() => existsSync(signal)).toBe(true);
    await expect.poll(() => second.exitCode).toBe(0);
    expect(app.windows()).toHaveLength(1);
  } finally {
    if (second.exitCode === null) second.kill();
  }
});
