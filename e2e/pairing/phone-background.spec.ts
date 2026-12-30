import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import type { Writable } from "node:stream";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { button, openPhone } from "../fixtures/phone-browser.ts";
import { workspaceWindow } from "../fixtures/desktop-window.ts";
import { desktopOptions, type ScriptedWorkspace } from "../fixtures/scripted-workspace.ts";
import { peer, serverTests, startWeb } from "@tuki/testing/paths";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
let dir: string, descriptor: string;
let app: ElectronApplication;
let electronProcess: ChildProcess;
let host: ChildProcessByStdio<Writable, null, null> | undefined;

test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 780 } });

test.beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), "tuki-background-"));
  descriptor = join(dir, "profile", "running.json");
});

async function open(script: `${string}.ts`, remote?: Record<string, string>, standalone = false) {
  const data = join(dir, "profile");
  const adapter = resolve(serverTests, script);
  const env: Record<string, string> = {
    ...process.env,
    ...remote,
    TUKI_WORKSPACE: dir,
    TUKI_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(data, ".claude"),
    CODEX_HOME: join(data, ".codex"),
    TUKI_CLAUDE_ADAPTER: adapter,
    TUKI_CODEX_ADAPTER: adapter,
  };
  delete env.NODE_V8_COVERAGE;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  delete env.TUKI_ACP_PROXY_CHAINS;
  if (standalone) {
    host = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
      env,
      windowsHide: true,
      stdio: ["pipe", "ignore", "inherit"],
    });
    // The API publishes running.json before the web host binds the phone port.
    await expect
      .poll(async () => {
        const web = await readFile(join(data, "web.json"), "utf8")
          .then(JSON.parse)
          .catch(() => null);
        return web?.pid;
      })
      .toBe(host.pid);
  }
  app = await electron.launch(desktopOptions(env));
  electronProcess = app.process();
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(data);
  const desktop = await workspaceWindow(app);
  await expect(prompt(desktop)).toBeVisible();
  return desktop;
}

test.afterEach(async () => {
  try {
    if (electronProcess?.exitCode === null) await app.close();
    if (host?.exitCode === null) {
      const exited = once(host, "exit");
      host.stdin.end();
      await exited;
    }
    expect(existsSync(descriptor)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  }
});

test("closing a phone host keeps a pending turn alive until tray Quit", async ({ page: phone }) => {
  const { desktop, close } = await openPhone({ open }, phone);
  try {
    const win = await app.browserWindow(desktop);
    const pid = async () => JSON.parse(await readFile(descriptor, "utf8")).pid;
    const initial = await pid();
    // Electron has no tray menu getter. Keep the real menu installed on first close.
    const tray = await app.evaluateHandle(({ Tray }) => {
      const original = Tray.prototype.setContextMenu;
      let observed: Electron.Menu | null = null;
      Tray.prototype.setContextMenu = function (menu) {
        Tray.prototype.setContextMenu = original;
        original.call(this, menu);
        observed = menu;
      };
      return {
        click(label: string) {
          const item = observed?.items.find((item) => item.label === label);
          if (!item) throw new Error("Missing tray item " + label);
          item.click();
        },
      };
    });
    await prompt(desktop).fill("approval");
    await prompt(desktop).press("Enter");
    await expect(button(phone, "Allow once")).toBeVisible();
    const hide = async () => {
      await win.evaluate((win) => win.close());
      await expect
        .poll(() => win.evaluate((win) => !win.isDestroyed() && !win.isVisible()))
        .toBe(true);
    };
    await hide();
    await button(phone, "Allow once").click();
    await expect(phone.locator(".message.agent").last()).toContainText("Permission: once");
    await tray.evaluate((tray) => tray.click("Open"));
    await expect.poll(() => win.evaluate((win) => win.isVisible())).toBe(true);
    await expect(desktop.locator(".message.agent").last()).toContainText("Permission: once");
    expect(await pid()).toBe(initial);
    await hide();
    const exited = once(electronProcess, "exit");
    await tray.evaluate((tray) => tray.click("Quit"));
    expect(await exited).toEqual([0, null]);
    expect(existsSync(descriptor)).toBe(false);
  } finally {
    await close();
  }
});

async function closeWindow(desktop: Page) {
  const win = await app.browserWindow(desktop);
  await win.evaluate((win) => win.close());
  await expect.poll(() => desktop.isClosed()).toBe(true);
  if (process.platform !== "darwin") await expect.poll(() => electronProcess.exitCode).toBe(0);
}

test("closing a local-only desktop closes its window", async () => {
  await closeWindow(await open(peer));
});

for (const reason of ["query-session-end", "shutdown", "unavailable tray"]) {
  test("a phone host allows close on " + reason, async ({ page: phone }) => {
    const { desktop, close } = await openPhone({ open }, phone);
    try {
      await app.evaluate(({ BrowserWindow, powerMonitor, Tray }, reason) => {
        if (reason === "unavailable tray") {
          Tray.prototype.setContextMenu = () => {
            throw new Error("Tray unavailable");
          };
          return;
        }
        const target = reason === "shutdown" ? powerMonitor : BrowserWindow.getAllWindows()[0]!;
        target.emit(reason, {
          preventDefault() {
            throw new Error("Blocked shutdown");
          },
        });
      }, reason);
      await closeWindow(desktop);
    } finally {
      await close();
    }
  });
}

test("closing a desktop attached to a phone host leaves the host running", async ({
  page: phone,
}) => {
  const workspace: Pick<ScriptedWorkspace, "open"> = {
    open: (script, remote) => open(script, remote, true),
  };
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await closeWindow(desktop);
    await prompt(phone).fill("still connected");
    await button(phone, "Send message").click();
    await expect(phone.locator(".message.agent").last()).toContainText("Received: still connected");
  } finally {
    await close();
  }
});
