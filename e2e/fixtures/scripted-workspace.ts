import {
  _electron as electron,
  expect,
  test as base,
  type Page,
  type ElectronApplication,
} from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { workspaceWindow } from "./desktop-window.ts";
import { desktopDir, peersDir } from "@tuki/testing/paths";

// Use the desktop package's installed Electron even when Playwright runs from the repo root.
const require = createRequire(join(desktopDir, "package.json"));
export function desktopOptions(env: Record<string, string>, cwd = desktopDir) {
  const profile = env.TUKI_DATA_DIR;
  if (!profile || !isAbsolute(profile))
    throw new Error("Set an absolute test profile before launch");
  return {
    executablePath: require("electron") as string,
    args: ["--user-data-dir=" + profile, desktopDir],
    cwd,
    env,
  };
}

export async function blockDesktopCatalog(page: Page) {
  // On Windows the first document is temporary. Installing routes during
  // the renderer swap can leave even later requests without interception.
  await page.waitForURL((url) => url.protocol === "file:");
  await page.route("https://models.dev/**", (route) => route.abort());
}

export interface ScriptedWorkspace {
  dir: string;
  readonly application: ElectronApplication;
  open(script: `${string}.ts`, options?: Record<string, string>): Promise<Page>;
  close(): Promise<void>;
}

export async function deleteReviewedThread(desktop: Page, id: string) {
  await desktop.evaluate(async (threadId) => {
    const { review } = await window.tuki.remote.request({ type: "threadImpact", threadId });
    if (!review) throw new Error("Missing deletion review");
    await window.tuki.remote.request({
      type: "thread",
      threadId,
      action: { type: "deleteThread", review },
    });
  }, id);
}

// The desktop can be ready while its browser host is still reconnecting.
export async function openBrowserViewer(web: Page, data: string) {
  const server = JSON.parse(await readFile(join(data, "running.json"), "utf8"));
  let port: number;
  await expect(async () => {
    const host = JSON.parse(await readFile(join(data, "web.json"), "utf8"));
    expect(host.serverPid).toBe(server.pid);
    expect(host.apiPort).toBe(server.port);
    expect(host.port).toBeGreaterThan(0);
    port = host.port;
  }).toPass({ timeout: 10_000 });
  await web.goto("http://127.0.0.1:" + port! + "/#" + server.clientToken);
}

// A fresh desktop-owned server and browser viewer. Only an explicit restart
// within the same test keeps the profile.
export const test = base.extend<{ workspace: ScriptedWorkspace; switches: string[] }>({
  // Chromium switches for the desktop app. Set them with test.use.
  switches: [[], { option: true }],
  workspace: async ({ page: web, switches }, use) => {
    await web.route("https://models.dev/**", (route) => route.abort());
    // A Windows short path can disagree with context discovery and file URLs.
    const parent = await realpath(tmpdir());
    const dir = await mkdtemp(join(parent, "tuki-scripted-"));
    const data = join(dir, "profile");
    const descriptor = join(data, "running.json");
    let app: ElectronApplication | undefined;
    const open: ScriptedWorkspace["open"] = async (script, options) => {
      const adapter = resolve(peersDir, script);
      const env: Record<string, string> = {
        ...process.env,
        ...options,
        TUKI_WORKSPACE: dir,
        TUKI_DATA_DIR: data,
        TUKI_CLAUDE_ADAPTER: adapter,
        TUKI_CODEX_ADAPTER: adapter,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      delete env.TUKI_ACP_PROXY_CHAINS;
      const launch = desktopOptions(env);
      app = await electron.launch({ ...launch, args: [...switches, ...launch.args] });
      const desktop = await workspaceWindow(app);
      await blockDesktopCatalog(desktop);
      await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
      await openBrowserViewer(web, data);
      await expect(web.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
      return desktop;
    };
    async function close() {
      if (!app) return;
      await web.goto("about:blank");
      await app.close();
      app = undefined;
      await expect.poll(() => existsSync(descriptor)).toBe(false);
    }
    try {
      await use({
        dir,
        open,
        close,
        get application() {
          if (!app) throw new Error("Open the workspace first.");
          return app;
        },
      });
    } finally {
      await close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8 });
    }
  },
});

// Markdown drops a backslash before punctuation, as in a Windows path with a folder named _temp.
export const shownPath = (path: string) => path.replace(/\\(?=[!-/:-@[-`{-~])/g, "");

// Opening the picker alone must never start an agent or resume a pending session.
export async function startAgent(page: Page) {
  await page.getByRole("button", { name: /^Select model,/ }).click();
  await page.getByRole("option", { name: /Start session$/ }).click();
  await page.keyboard.press("Escape");
}
