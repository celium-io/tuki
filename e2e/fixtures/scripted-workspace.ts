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
  const launchEnv: Record<string, string> = { ...env, TUKI_BACKGROUND_WINDOW: "1" };
  return {
    executablePath: require("electron") as string,
    args: ["--user-data-dir=" + profile, desktopDir],
    cwd,
    env: launchEnv,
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

// Tests of shared host-only actions need two trusted renderers. Playwright alone
// serves this entry, scoped to the disposable API origin. Never serve it in web.
export async function openLocalRenderer(page: Page, data: string) {
  const server = JSON.parse(await readFile(join(data, "running.json"), "utf8"));
  const origin = "http://127.0.0.1:" + server.port;
  const dist = resolve(import.meta.dirname, "../renderer/dist");
  const html = await readFile(join(dist, "index.html"), "utf8");
  await page.context().route(origin + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: html.replace(
          "<head>",
          '<head><meta name="test-viewer" content="' + server.clientToken + '">',
        ),
      });
    }
    if (/^\/assets\/[\w.-]+$/.test(path)) return route.fulfill({ path: join(dist, path) });
    return route.fallback();
  });
  // Chromium treats a document fulfilled by Playwright as a public network page.
  await page.context().grantPermissions(["local-network-access"], { origin });
  await page.goto(origin + "/");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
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
  const origin = "http://127.0.0.1:" + port!;
  await web.goto(origin);
  const pair = web.getByRole("button", { name: "Pair device", exact: true });
  const composer = web.getByRole("textbox", { name: "Message", exact: true });
  await expect(pair.or(composer)).toBeVisible();
  if (await composer.isVisible()) return;
  const response = await fetch("http://127.0.0.1:" + server.port + "/admin", {
    method: "POST",
    headers: { Authorization: "Bearer " + server.token },
    body: JSON.stringify({ type: "phones", action: "pairLocal" }),
  });
  expect(response.ok).toBe(true);
  const link = await response.json();
  expect(link.origin).toBe(origin);
  await web.getByLabel("Private pairing link").fill(origin + "/#pair=" + link.pair);
  await web.getByLabel("Device name").fill("Local workspace");
  await pair.click();
  await expect(composer).toBeVisible();
}

// A fresh desktop-owned server and browser viewer. Only an explicit restart
// within the same test keeps the profile.
export const test = base.extend<{
  workspace: ScriptedWorkspace;
  switches: string[];
  localViewer: boolean;
  separateProject: boolean;
}>({
  // Chromium switches for the desktop app. Set them with test.use.
  switches: [[], { option: true }],
  separateProject: [false, { option: true }],
  localViewer: [true, { option: true }],
  workspace: async ({ page: web, switches, separateProject, localViewer }, use) => {
    await web.route("https://models.dev/**", (route) => route.abort());
    // A Windows short path can disagree with context discovery and file URLs.
    const parent = await realpath(tmpdir());
    const root = await mkdtemp(join(parent, "tuki-scripted-"));
    const dir = separateProject ? await mkdtemp(join(root, "project-")) : root;
    const data = join(root, "profile");
    const descriptor = join(data, "running.json");
    let app: ElectronApplication | undefined;
    const open: ScriptedWorkspace["open"] = async (script, options) => {
      const adapter = resolve(peersDir, script);
      const env: Record<string, string> = {
        ...process.env,
        // These journeys exercise a cold adapter unless the launch itself is under test.
        TUKI_AUTO_CONNECT: "0",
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
      if (localViewer) await openLocalRenderer(web, data);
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
      await rm(root, { recursive: true, force: true, maxRetries: 8 });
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
