import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubPeer, peer } from "@tuki/testing/paths";
import { isWorkspace, workspaceWindow } from "./desktop-window.ts";
import { blockDesktopCatalog, desktopOptions } from "./scripted-workspace.ts";

interface Desktop {
  root: string;
  workspace: string;
  readonly page: Page;
  readonly app: ElectronApplication;
  git(...args: string[]): string;
  button(name: string | RegExp): Locator;
  prompt(): Locator;
  send(text: string): Promise<void>;
  threadAction(name: string): Promise<void>;
  closeApp(): Promise<void>;
  relaunch(): Promise<Page>;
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

export async function runShellCommand(page: Page, command: string) {
  // xterm creates its input before the host shell has printed its first prompt.
  await expect(page.locator(".xterm-rows").first()).toContainText(/\S/);
  const input = page.locator(".xterm-helper-textarea").first();
  await input.pressSequentially(command);
  await input.press("Enter");
}

// A saved draft can add a row and move this one from under the pointer. Hover again when it does.
export async function openThreadActions(page: Page, title: string, group = "Projects") {
  const row = page.getByRole("navigation", { name: group }).getByText(title, { exact: true });
  const actions = page.getByRole("button", { name: "Actions for " + title, exact: true });
  await expect(async () => {
    await row.hover({ timeout: 1000 });
    await actions.click({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

export const test = base.extend<{ desktop: Desktop; registryAgent: boolean }>({
  registryAgent: [false, { option: true }],
  desktop: async ({ registryAgent }, use, info) => {
    const root = await mkdtemp(join(tmpdir(), "tuki-e2e-"));
    const workspace = join(root, "workspace");
    let app: ElectronApplication | undefined;
    let page!: Page;
    const errors: string[] = [];
    async function closeApp() {
      await app?.close();
      app = undefined;
    }
    function git(...args: string[]) {
      return execFileSync("git", ["-C", workspace, ...args], {
        windowsHide: true,
        encoding: "utf8",
      }).trim();
    }
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
    const prompt = () => page.getByRole("textbox", { name: "Message", exact: true });
    try {
      execFileSync("git", ["init", "--quiet", workspace], { windowsHide: true });
      git("config", "user.name", "Tuki Tests");
      git("config", "user.email", "tests@example.invalid");
      git("config", "core.hooksPath", join(root, "disabled"));
      git("config", "commit.gpgSign", "false");
      await writeFile(join(workspace, "index.html"), "<h1>Tuki preview</h1>");
      const env: Record<string, string> = {
        ...process.env,
        TUKI_WORKSPACE: workspace,
        TUKI_TEST_GH_COMMAND: JSON.stringify([process.execPath, githubPeer, root]),
        TUKI_DATA_DIR: join(root, ".profile"),
        TUKI_AUTO_CONNECT: "0",
        TUKI_CLAUDE_ADAPTER: peer,
        TUKI_CODEX_ADAPTER: peer,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      if (registryAgent) {
        await mkdir(join(root, ".profile"));
        await writeFile(
          join(root, ".profile", "agents.json"),
          JSON.stringify({
            "registry-demo": {
              name: "Demo ACP",
              version: "1.0.0",
              enabled: true,
              command: [process.execPath, peer],
            },
          }),
        );
      }

      const launchOptions = desktopOptions(env);
      async function launch() {
        app = await electron.launch(launchOptions);
        app.process().stderr!.on("data", (data) => {
          if (process.env.TUKI_E2E_LOG || /Error:|panic/i.test(data.toString()))
            console.error(data.toString().replace(/token=[^&\s]+/g, "token=\u2026"));
        });
        app.context().on("weberror", (error) => {
          const source = error.page();
          if (source && isWorkspace(source)) errors.push(error.error().message);
        });
        page = await workspaceWindow(app);
        await blockDesktopCatalog(page);
        return page;
      }
      await launch();
      await expect(prompt()).toBeVisible();
      await use({
        root,
        workspace,
        git,
        button,
        prompt,
        closeApp,
        get app() {
          if (!app) throw new Error("Electron is not running");
          return app;
        },
        get page() {
          return page;
        },
        async relaunch() {
          await closeApp();
          return launch();
        },
        async send(text) {
          await prompt().fill(text);
          await prompt().press("Enter");
        },
        async threadAction(name) {
          await button("Thread menu").click();
          await page.getByRole("menuitem", { name, exact: true }).click();
        },
      });
    } finally {
      if (page && !page.isClosed())
        await page.screenshot({ path: info.outputPath("desktop.png") }).catch(() => {});
      try {
        await closeApp();
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
    expect(errors).toEqual([]);
  },
});
