import { test, expect, _electron as electron } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { platform } from "../../src/main/registry.ts";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { workspaceWindow } from "../../../../e2e/fixtures/desktop-window.ts";

test("Get started can be skipped and reopened to install a first agent and receive a reply", async () => {
  const info = test.info();
  const root = await mkdtemp(join(tmpdir(), "tuki-intro-"));
  const env: Record<string, string> = {
    ...process.env,
    TUKI_DATA_DIR: join(root, "profile"),
    HOME: root,
    USERPROFILE: root,
    APPDATA: join(root, "Roaming"),
    LOCALAPPDATA: join(root, "Local"),
  };
  for (const key of Object.keys(env))
    if (
      [
        "TUKI_WORKSPACE",
        "TUKI_CODEX_ADAPTER",
        "TUKI_CLAUDE_ADAPTER",
        "ELECTRON_RUN_AS_NODE",
        "ELECTRON_RENDERER_URL",
        "PATH",
      ].includes(key.toUpperCase())
    )
      delete env[key];
  env.PATH =
    process.platform === "win32" ? join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
  const app = await electron.launch(desktopOptions(env));
  try {
    const page = await workspaceWindow(app);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(draft).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await page.screenshot({ path: info.outputPath("welcome.png") });
    const sha256 = createHash("sha256")
      .update(await readFile(process.execPath))
      .digest("hex");
    await app.evaluate(
      async (_electron, { platform, peer, sha256, node }) => {
        const { readFile } = process.getBuiltinModule("fs/promises");
        const archive = "https://example.invalid/agent.exe";
        globalThis.fetch = async (url) => {
          if (url === archive) {
            const result = new Response(new Uint8Array(await readFile(node)));
            Object.defineProperty(result, "url", { value: archive });
            return result;
          }
          if (url !== "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
            throw new Error("Unexpected request");
          return Response.json({
            agents: [
              {
                id: "garden",
                name: "Garden",
                version: "1.0.0",
                distribution: {
                  binary: { [platform]: { archive, sha256, cmd: "agent.exe", args: [peer] } },
                },
              },
            ],
          });
        };
      },
      { platform, peer, sha256, node: process.execPath },
    );
    await draft.fill("Garden map");
    await page.getByRole("link", { name: "Get started" }).click();
    await button("Skip for now").click();
    await expect(draft).toHaveValue("Garden map");
    await page.keyboard.press("Control+Comma");
    await button("Get started").click();
    await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible();
    await expect(button("Install")).toBeEnabled();
    await page.screenshot({ path: info.outputPath("setup.png") });
    const [review] = await Promise.all([app.waitForEvent("window"), button("Install").click()]);
    await review.getByRole("button", { name: "Trust and enable" }).click();
    await expect(page.getByRole("region", { name: "Garden" })).toBeVisible();
    await button("Back to chat").click();
    await expect(draft).toHaveValue("Garden map");
    await button("Select model").click();
    await page.getByRole("option", { name: "Garden", exact: true }).click();
    await expect(button("Select model, Garden, Demo")).toBeVisible();
    await page.keyboard.press("Escape");
    await draft.press("Enter");
    await expect(page.getByText("Received: Garden map", { exact: true })).toBeVisible();
    await expect(button("New terminal")).toHaveCount(0);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
