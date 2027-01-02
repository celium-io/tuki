// Live turns require explicit opt-in for each provider.
import { randomUUID } from "node:crypto";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { workspaceWindow } from "../../../e2e/fixtures/desktop-window.ts";
import { serverEnvironment } from "@tuki/testing/server-environment";

const require = createRequire(import.meta.url);
const root = await mkdtemp(join(tmpdir(), "tuki-providers-"));
const workspace = join(root, "workspace");
await mkdir(workspace);
const env: Record<string, string> = {
  ...serverEnvironment(),
  TUKI_BACKGROUND_WINDOW: "1",
  TUKI_WORKSPACE: workspace,
  TUKI_DATA_DIR: join(root, "profile"),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;

const live = new Set<string>();
if (env.TUKI_LIVE_CODEX === "1") live.add("Codex");
if (env.TUKI_LIVE_CLAUDE === "1") live.add("Claude Code");
let app;
try {
  for (const [provider, key] of [
    ["Claude Code", "TUKI_CLAUDE_ADAPTER"],
    ["Codex", "TUKI_CODEX_ADAPTER"],
  ] as const) {
    if (live.size && !live.has(provider)) delete env[key];
    else if (!env[key]) throw new Error("Set " + key + " to the installed adapter entry point.");
  }
  const proxy = env.TUKI_TEST_PROXY === "1";
  if (proxy) {
    if (env.TUKI_ACP_PROXY_CHAINS || live.size)
      throw new Error("Use the test proxy without a configured chain or live turns.");
    env.TUKI_ACP_PROXY_CHAINS = join(root, "chains.json");
    const chains = Object.fromEntries(
      ["claude", "codex"].map((name) => [
        name,
        [
          {
            command: process.execPath,
            args: [resolve("../server/tests/proxy/relay.ts"), name, join(root, name + ".log")],
            env: { PROXY_NAME: name },
          },
        ],
      ]),
    );
    await writeFile(env.TUKI_ACP_PROXY_CHAINS, JSON.stringify(chains));
  }
  app = await electron.launch({
    executablePath: require("electron"),
    args: ["--user-data-dir=" + join(root, "profile"), "."],
    env,
  });
  const page = await workspaceWindow(app);
  await page.waitForURL((url) => url.protocol === "file:");
  await page.route("https://models.dev/**", (route) => route.abort());
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  for (const provider of ["Claude Code", "Codex"]) {
    if (live.size && !live.has(provider)) continue;
    if (provider === "Codex") {
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Commands and threads" }).fill("New Codex thread");
      await page.getByRole("option", { name: "New Codex thread", exact: true }).click();
      await expect(page.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
        /Codex/,
      );
    }
    await button("Thread menu").click();
    await page.getByRole("menuitem", { name: "Session setup", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Session setup" });
    await setup.getByRole("button", { name: "Preview agent settings" }).click();
    await expect(setup.getByRole("button", { name: "Preview agent settings" })).toBeEnabled({
      timeout: 40000,
    });
    const status = setup.getByRole("alert");
    const hasPreview = (await status.count()) === 0;
    if (!hasPreview) {
      await expect(status).toHaveText("This agent does not offer a settings preview.");
      console.log(provider, "does not advertise a settings preview.");
    } else {
      const choices = await setup
        .getByRole("region", { name: "Starting settings" })
        .locator("select, [role=group]")
        .count();
      if (!choices)
        await expect(setup.getByText("The agent returned no editable settings.")).toBeVisible();
      console.log(provider, "previewed", choices, "settings.");
    }
    await page.keyboard.press("Escape");
    const picker = page.getByRole("button", { name: /^Select model,/ });
    await picker.click();
    if (provider === "Claude Code")
      await page.getByRole("option", { name: /Start session$/ }).click();
    const settings = page.getByRole("group", { name: "Approvals", exact: true });
    await settings.or(page.locator(".notice")).first().waitFor({ timeout: 100000 });
    if (!(await settings.isVisible()))
      throw new Error(provider + ": " + (await page.locator(".notice").first().innerText()));
    const controls = await page.locator(".model-footer select, .model-footer [role=group]").count();
    expect(controls).toBeGreaterThan(0);
    await expect(settings.getByRole("button", { pressed: true })).toHaveAttribute(
      "value",
      /^(default|read-only|plan)$/,
    );
    console.log(provider, "connected with a review mode and", controls, "controls.");
    await page.keyboard.press("Escape");
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    if (live.has(provider)) {
      const token = randomUUID().slice(0, 8);
      const replies = page.locator(".message.agent");
      async function turn(text: string, expected: string) {
        await prompt.fill(text);
        await prompt.press("Enter");
        await expect(replies.last()).toContainText(expected, { timeout: 120000 });
        await expect(button("Stop")).toHaveCount(0, { timeout: 30000 });
      }
      await turn(
        "Do not use tools. Remember the code " + token + " and reply only READY.",
        "READY",
      );
      await button("Thread menu").click();
      await page.getByRole("menuitem", { name: "Disconnect agent" }).click();
      await picker.click();
      await expect(page.getByRole("option", { name: /Start session$/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await page.reload();
      await expect(page.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
        new RegExp(provider),
      );
      await turn("Without using tools, reply only with the code from my previous message.", token);
      await expect(replies).toHaveCount(2);
      await expect(page.locator(".message.user")).toHaveCount(2);
      console.log(provider, "answered and recalled the code after disconnect and reload.");
      await button("Thread menu").click();
      const fork = page.getByRole("menuitem", { name: "Fork agent session" });
      if (await fork.isVisible()) {
        await fork.click();
        await expect(button(/^Open parent thread, .+/)).toBeVisible();
        await turn(
          "Without using tools, reply only with the code from the parent conversation.",
          token,
        );
        await button(/^Open parent thread, .+/).click();
        await expect(replies).toHaveCount(2);
        await expect(page.locator(".message.user")).toHaveCount(2);
        console.log(provider, "recalled the code in a native fork and preserved the parent.");
      } else {
        await page.keyboard.press("Escape");
        console.log(provider, "did not advertise native fork.");
      }
    }
    await prompt.fill("/");
    await expect(page.getByRole("listbox", { name: "Agent commands" })).toBeVisible({
      timeout: 20000,
    });
    await prompt.clear();
    await page.getByRole("button", { name: "Open thread sidebar" }).click();
    const tools = page.getByLabel("Workspace tools for this session");
    await expect(tools).toBeEnabled();
    await expect(tools).toBeChecked({ checked: provider === "Codex" && !live.has(provider) });
    await page.getByRole("button", { name: "Close thread sidebar" }).click();
    await button("Thread menu").click();
    for (const name of ["Session setup", "Agent account", "Disconnect agent"])
      await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "Agent account", exact: true }).click();
    // Do not log labels, account IDs or quota. No provider write or login.
    const account = page.getByRole("dialog", { name: /account$/i });
    await expect(account).toBeVisible();
    await expect
      .poll(
        async () =>
          account
            .locator("p")
            .evaluateAll((items: HTMLSelectElement[]) =>
              items.some((item) =>
                /^(authenticated|unauthenticated|not required|unknown|This agent does not report sign-in status\.)/i.test(
                  item.textContent ?? "",
                ),
              ),
            ),
        { timeout: 40000 },
      )
      .toBe(true);
    await account.getByRole("button", { name: "Close", exact: true }).click();
    console.log(provider, "returned an account state or explicitly lacks status support.");
    if (proxy) {
      const name = provider === "Codex" ? "codex" : "claude";
      const trace = (await readFile(join(root, name + ".log"), "utf8")).trim().split("\n");
      expect(trace).toContain("session/new");
      if (hasPreview) expect(trace).toContain("session/options");
      console.log(provider, "routed through the local test proxy.");
    }
  }
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
