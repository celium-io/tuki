import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { platform } from "../../src/main/registry.ts";
import { workspaceWindow } from "../../../../e2e/fixtures/desktop-window.ts";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";
import type { RunningWebHost } from "@tuki/protocol";

async function reviewAfter(app: ElectronApplication, button: Locator) {
  const [review] = await Promise.all([app.waitForEvent("window"), button.click()]);
  await expect(review.getByRole("button", { name: "Cancel" })).toBeEnabled();
  const child = await app.browserWindow(review);
  expect(await child.evaluate((win) => win.isVisible() || win.isFocused() || win.isModal())).toBe(
    false,
  );
  await expect(review.getByText(/file, environment and network access/)).toBeVisible();
  expect(await review.evaluate(() => "desktop" in window || "tuki" in window)).toBe(false);
  return review;
}

// The card's menu closes after each choice.
async function openOptions(card: Locator) {
  await card.getByRole("button", { name: / options$/ }).click();
  return (name: string) => card.page().getByRole("menuitem", { name, exact: true });
}

test("local programs wait for selection and approval, then use the chosen CLI across reloads", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tuki local programs ")));
  const profile = join(root, "profile");
  const programs = join(root, "Programs & Tools");
  const win = process.platform === "win32";
  const cli = join(programs, win ? "codex.exe" : "codex");
  const script = win
    ? join(programs, "node_modules/@agentclientprotocol/codex-acp/dist/index.js")
    : join(programs, "codex-acp");
  const marker = join(root, "started.txt");
  const env: Record<string, string> = {
    ...process.env,
    TUKI_WORKSPACE: root,
    TUKI_DATA_DIR: profile,
  };
  for (const key of Object.keys(env))
    if (
      [
        "ELECTRON_RUN_AS_NODE",
        "ELECTRON_RENDERER_URL",
        "TUKI_CLAUDE_ADAPTER",
        "TUKI_CODEX_ADAPTER",
        "PATH",
      ].includes(key.toUpperCase())
    )
      delete env[key];
  Object.assign(env, {
    HOME: root,
    USERPROFILE: root,
    APPDATA: join(root, "Roaming"),
    LOCALAPPDATA: join(root, "Local"),
    PATH: win
      ? programs + delimiter + join(process.env.SystemRoot!, "System32")
      : programs + ":/usr/bin:/bin",
  });
  let app;
  try {
    await mkdir(dirname(script), { recursive: true });
    await copyFile(process.execPath, join(programs, win ? "node.exe" : "node"));
    await writeFile(cli, "fixture only", { mode: 0o755 });
    if (win) await writeFile(join(programs, "codex-acp.cmd"), "never execute a batch shim");
    await writeFile(
      script,
      "#!/usr/bin/env node\n" +
        "require('node:fs').writeFileSync(" +
        JSON.stringify(marker) +
        ", process.env.CODEX_PATH);\n" +
        "void import(" +
        JSON.stringify(pathToFileURL(peer).href) +
        ");",
      { mode: 0o755 },
    );
    app = await electron.launch(desktopOptions(env));
    const page = await workspaceWindow(app);
    let reviews = 0;
    app.on("window", () => reviews++);
    const descriptor = join(profile, "web.json");
    const host: RunningWebHost | undefined = existsSync(descriptor)
      ? JSON.parse(await readFile(descriptor, "utf8"))
      : undefined;
    const review = await app.evaluateHandle(
      (_electron, probe) => {
        const state = { network: 0, finish: () => {} };
        const request = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          // Reloads revalidate the fixture's browser host independently of agent setup.
          if (url === probe && init?.method === "HEAD" && init.redirect === "error")
            return request(url, init);
          if (url === "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
            return Response.json({ agents: [] });
          state.network++;
          throw new Error("Unexpected network access");
        };
        return state;
      },
      host ? `http://127.0.0.1:${host.port}/` : null,
    );
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const records = () => page.evaluate(() => window.tuki.agents.list());
    const cards = page.getByRole("region", { name: "Codex", exact: true });
    const card = (version: string) => cards.filter({ hasText: version });
    const choose = async (version: string, name: string) =>
      (await openOptions(card(version)))(name).click();
    const open = async () => {
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
      await button("Thread menu").click();
      for (const name of ["Session setup", "Agent account"])
        await expect(page.getByRole("menuitem", { name, exact: true })).toBeDisabled();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+Comma");
      await button("Providers & accounts").click();
    };
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Check the forecast");
    await draft.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Message not sent." })).toBeVisible();
    await expect(draft).toHaveValue("Check the forecast");
    await expect(button("Use Codex")).toBeEnabled();
    await expect(button("Choose another agent")).toBeEnabled();
    await expect(page.getByRole("button", { name: /^Select model/ })).toHaveCount(0);
    expect(await records()).toEqual([]);
    expect(reviews).toBe(0);
    const local = await reviewAfter(app, button("Use Codex"));
    await expect(local.locator("dl")).toContainText(script);
    await expect(local.locator("dl")).toContainText(cli);
    await expect(local.locator("html")).toHaveCSS(
      "color-scheme",
      await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
    );
    expect(
      await local
        .locator("header")
        .evaluate((header) => header.scrollHeight <= header.clientHeight),
    ).toBe(true);
    // Programmatic clicks must never stand in for the user's trust decision.
    await local
      .getByRole("button", { name: "Trust and enable" })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(local.getByRole("button", { name: "Cancel" })).toBeFocused();
    // The modal closes on keydown. It cannot receive a subsequent keyup.
    await Promise.all([local.waitForEvent("close"), local.keyboard.down("Escape")]);
    await expect(button("Use Codex")).toBeEnabled();
    expect(await records()).toEqual([]);
    expect(await readdir(root)).not.toContain("started.txt");
    const approved = await reviewAfter(app, button("Use Codex"));
    await approved.keyboard.press("Tab");
    await expect(approved.getByRole("button", { name: "Trust and enable" })).toBeFocused();
    await Promise.all([approved.waitForEvent("close"), approved.keyboard.down("Enter")]);
    await expect(draft).toHaveValue("Check the forecast");
    await expect(button("Use Codex")).toHaveCount(0);
    await page.keyboard.press("Control+Comma");
    await button("Providers & accounts").click();
    await expect(card("Local").getByRole("button", { name: "Codex options" })).toBeEnabled();
    expect(await records()).toMatchObject([{ id: "codex", enabled: true, version: "Local" }]);
    await choose("Local", "Disable");
    await expect(button("Enable")).toBeEnabled();
    await page.reload();
    await open();
    await expect(button("Enable")).toBeEnabled();
    await expect(button("Use Codex")).toHaveCount(0);
    expect(await records()).toMatchObject([{ id: "codex", enabled: false }]);
    await button("Enable").click();
    await button("Manage Default").click();
    await page.getByRole("menuitem", { name: "Sign-in and usage" }).click();
    await expect(button("Sign in via terminal")).toBeVisible();
    expect(await readFile(marker, "utf8")).toEqual(cli);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.confirm = () => true;
    });
    await choose("Local", "Remove");
    await expect(button("Use Codex")).toBeEnabled();
    expect(await records()).toEqual([]);
    expect(await readFile(cli, "utf8")).toEqual("fixture only");
    expect(await review.evaluate((s) => s.network)).toBe(0);
    // Existing explicit registry providers retain their ID after an upgrade.
    // A stale row may still have been clicked while another viewer added one.
    await page.evaluate(
      async (command) => {
        await window.tuki.remote.request({
          type: "saveAgent",
          id: "registry-codex-acp",
          revision: null,
          agent: { name: "Codex", version: "1.0.0", command, enabled: true },
        });
      },
      [process.execPath, peer],
    );
    await expect(card("1.0.0").getByRole("button", { name: "Codex options" })).toBeEnabled();
    await expect(button("Use Codex")).toHaveCount(0);
    await expect(
      page.evaluate(() =>
        window.tuki.agents.useDetected!({
          id: "codex",
          name: "Codex",
          adapter: true,
          cli: true,
        }),
      ),
    ).rejects.toThrow(/already configured/);
    expect(reviews).toBe(2);
    // A saved bundled session needs its original ID. Opt in separately without
    // redirecting its history or modifying the explicit registry installation.
    const [prior] = await records();
    await page.evaluate(
      (workspace) =>
        window.tuki.remote.request({
          type: "importThread",
          data: {
            thread: {
              id: crypto.randomUUID(),
              workspace,
              provider: "codex",
              sessionId: "pre-upgrade-session",
              title: "Earlier conversation",
              updated: Date.now(),
              draft: "",
            },
            entries: [],
            usage: [],
          },
        }),
      root,
    );
    await expect(page.getByText(/Saved chats use this provider/)).toBeVisible();
    await expect(button("Use Codex")).toBeEnabled();
    expect(await records()).toEqual([prior]);
    const restored = await reviewAfter(app, button("Use Codex"));
    await restored.getByRole("button", { name: "Trust and enable" }).click();
    await expect(card("Local")).toBeVisible();
    await expect(button("Use Codex")).toHaveCount(0);
    const both = await records();
    expect(both).toHaveLength(2);
    expect(both.find((a) => a.id === "registry-codex-acp")).toEqual(prior);
    expect(both.find((a) => a.id === "codex")).toMatchObject({ version: "Local", enabled: true });
    await expect(
      page.evaluate(() =>
        window.tuki.agents.useDetected!({
          id: "codex",
          name: "Codex",
          adapter: true,
          cli: true,
        }),
      ),
    ).rejects.toThrow(/already configured/);
    expect(reviews).toBe(3);
    await choose("Local", "Remove");
    await expect(page.getByText(/Saved chats use this provider/)).toBeVisible();
    expect(await records()).toEqual([prior]);
    await choose("1.0.0", "Uninstall");
    await expect(button("Use Codex")).toBeEnabled();
    // Removing the local adapter must never silently authorize its replacement.
    await rm(script);
    await button("Refresh").click();
    await expect(button("Install adapter")).toBeEnabled();
    expect(await review.evaluate((s) => s.network)).toBe(0);
    const archive = "https://example.invalid/adapter.exe";
    const payload = "scripted adapter distribution";
    const sha256 = createHash("sha256").update(payload).digest("hex");
    await review.evaluate(
      (s, { platform, archive, payload, sha256 }) => {
        let failed = false;
        const beforeInstall = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (url === "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
            return Response.json({
              agents: [
                {
                  id: "codex-acp",
                  name: "Codex",
                  version: "1.0.0",
                  distribution: { binary: { [platform]: { archive, cmd: "adapter.exe", sha256 } } },
                },
              ],
            });
          if (url !== archive) return beforeInstall(url, init);
          s.network++;
          if (!failed) {
            failed = true;
            return new Response(null, { status: 503 });
          }
          const data = new TextEncoder().encode(payload);
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(data.slice(0, 8));
              s.finish = () => {
                controller.enqueue(data.slice(8));
                controller.close();
              };
            },
          });
          return Object.defineProperty(
            new Response(body, { headers: { "Content-Length": String(data.length) } }),
            "url",
            { value: url },
          );
        };
      },
      { platform, archive, payload, sha256 },
    );
    const adapter = await reviewAfter(app, button("Install adapter"));
    const progress = page.getByRole("progressbar", { name: /Setting up Codex/ });
    await expect(progress).toBeVisible();
    await expect(adapter.locator("dl")).toContainText(archive);
    await expect(adapter.locator("dl")).toContainText("Codex 1.0.0");
    await expect(adapter.locator("dl")).toContainText(cli);
    await adapter.getByRole("button", { name: "Cancel" }).click();
    await expect(button("Install adapter")).toBeEnabled();
    await expect(progress).toHaveCount(0);
    expect(await review.evaluate((s) => s.network)).toBe(0);
    expect(await records()).toEqual([]);
    const install = await reviewAfter(app, button("Install adapter"));
    await install.getByRole("button", { name: "Trust and enable" }).click();
    await expect(page.getByRole("alert")).toContainText("Agent download failed (503)");
    await expect(progress).toHaveCount(0);
    expect(await review.evaluate((s) => s.network)).toBe(1);
    expect(await records()).toEqual([]);
    const retry = await reviewAfter(app, button("Try again"));
    await expect(retry.locator("dl")).toContainText(archive);
    await retry.getByRole("button", { name: "Trust and enable" }).click();
    await expect(progress).toHaveAttribute("value", String(Math.floor(800 / payload.length)));
    await review.evaluate((s) => s.finish());
    await expect(progress).toHaveCount(0);
    await expect(card("1.0.0")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await review.evaluate((s) => s.network)).toBe(2);
    const saved = await records();
    expect(saved).toMatchObject([{ id: "codex", enabled: true, version: "1.0.0" }]);
    const file = join(profile, "agents", saved[0]!.installId!, "install.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      id: "codex",
      cli,
      automatic: false,
    });
    await review.dispose();
  } finally {
    if (app) await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("Electron reviews automatic updates, checks at startup, and cleans only retired versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "tuki-registry-"));
  const profile = join(root, "profile");
  const base = join(profile, "agents");
  const env: Record<string, string> = {
    ...process.env,
    TUKI_WORKSPACE: root,
    TUKI_DATA_DIR: profile,
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let app;
  try {
    app = await electron.launch(desktopOptions(env));
    const page = await workspaceWindow(app);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const payload = "fixture only";
    const sha256 = createHash("sha256").update(payload).digest("hex");
    let reviews = 0;
    app.on("window", () => reviews++);
    const registry = await app.evaluateHandle(
      (_electron, { platform, payload, sha256 }) => {
        const state = { version: "1.0.0" };
        globalThis.fetch = async (url) => {
          const version = state.version;
          const archive = "https://example.invalid/org/test/releases/v" + version + "/test.exe";
          if (url === archive) {
            const response = new Response(payload);
            Object.defineProperty(response, "url", { value: url });
            return response;
          }
          if (url !== "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
            throw new Error("Unexpected network access");
          return Response.json({
            agents: [
              {
                id: "managed",
                name: "Managed agent",
                version,
                distribution: { binary: { [platform]: { archive, cmd: "agent.exe", sha256 } } },
              },
            ],
          });
        };
        return state;
      },
      { platform, payload, sha256 },
    );
    const open = async () => {
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
      await page.keyboard.press("Control+Comma");
      await button("Providers & accounts").click();
    };
    await open();
    await page.getByText("Add an agent", { exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Search agents" })).toBeVisible();
    const install = await reviewAfter(app, button("Install"));
    await install.getByRole("button", { name: "Trust and enable" }).click();
    const card = page.getByRole("region", { name: "Managed agent" });
    await expect(page.getByText("Managed agent 1.0.0 installed.")).toBeVisible();
    const records = () => page.evaluate(() => window.tuki.agents.list());
    const initial = await records();
    await registry.evaluate((state) => {
      state.version = "1.1.0";
    });
    await button("Refresh").click();
    const manual = await reviewAfter(app, button("Update"));
    await manual.getByRole("button", { name: "Cancel" }).click();
    await expect(button("Update")).toBeEnabled();
    await expect(card).toContainText("1.1.0 available");
    await expect(page.getByText("Managed agent 1.1.0 installed.")).toHaveCount(0);
    expect(await records()).toEqual(initial);
    expect(await readdir(base)).toEqual([initial[0]!.installId]);
    const automatic = page.getByRole("menuitemcheckbox", { name: "Automatic updates" });
    await openOptions(card);
    await expect(automatic).toBeEnabled();
    const cancelled = await reviewAfter(app, automatic);
    await expect(cancelled.getByRole("heading")).toHaveText("Automatically update Managed agent?");
    await cancelled.close();
    await openOptions(card);
    await expect(automatic).toBeEnabled();
    await expect(automatic).not.toBeChecked();
    const updates = await reviewAfter(app, automatic);
    await updates.getByRole("button", { name: "Allow automatic updates" }).click();
    await expect(card).toContainText("Updates automatically");
    await openOptions(card);
    await expect(automatic).toBeChecked();
    await expect(automatic).toBeEnabled();
    const [old] = await readdir(base);
    await page.reload();
    await open();
    await expect
      .poll(records)
      .toMatchObject([{ id: "registry-managed", version: "1.1.0", enabled: true }]);
    await expect(card).toContainText("Updates automatically");
    expect(reviews).toBe(4);
    await registry.dispose();
    const installId = (await records())[0]?.installId;
    if (!installId) throw new Error("Missing managed install after update");
    expect(installId).not.toEqual(old);
    expect(
      JSON.parse(await readFile(join(base, installId, "install.json"), "utf8")).automatic,
    ).toBe(true);
    await page.evaluate(() => {
      window.confirm = () => true;
    });
    await page.getByText("Add an agent", { exact: true }).click();
    await button("Clean up old versions").click();
    await expect(page.getByText(/Removed 1 old installations/)).toBeVisible();
    expect(await readdir(base)).toEqual([installId]);
    await (await openOptions(card))("Uninstall").click();
    await expect(card).toHaveCount(0);
    expect(await records()).toEqual([]);
    await button("Clean up old versions").click();
    await expect(page.getByText(/Removed 1 old installations/)).toBeVisible();
    expect(await readdir(base)).toEqual([]);
  } finally {
    if (app) await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
