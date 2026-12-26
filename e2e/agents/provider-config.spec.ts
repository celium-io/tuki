import { type Page, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

for (const version of ["v1", "v2"]) {
  test(`ACP ${version} provider changes require confirmation and refresh in Electron and web`, async ({
    page: web,
    workspace,
  }) => {
    const log = join(workspace.dir, "providers.log");
    const operations = async () => (await readFile(log, "utf8")).trim().split("\n");
    const desktop = await workspace.open("capabilities.ts", {
      TUKI_TEST_PROVIDER_ACP: version,
      TUKI_TEST_PROVIDER_LOG: log,
    });
    await startAgent(desktop);
    const viewers = [desktop, web];
    const route = "https://example.org/v1";
    const config = JSON.stringify({
      apiType: "openai",
      baseUrl: route,
      headers: { Authorization: "Bearer fixture", "X-Route": "team" },
      _meta: { "test/revision": 3 },
    });
    async function openProviders(page: Page) {
      await page.getByRole("button", { name: "Thread menu" }).click();
      await expect(page.getByRole("menuitem", { name: "Disconnect agent" })).toBeEnabled();
      await page.getByRole("menuitem", { name: "Agent account" }).click();
      await page.getByText("Model providers", { exact: true }).click();
      await expect(page.locator(".provider-settings pre")).toContainText(
        `"test/version": "${version}"`,
      );
    }
    for (const page of viewers) await openProviders(page);
    await expect.poll(operations).toEqual(["providers/list", "providers/list"]);

    async function checkBoth(active: boolean) {
      for (const page of viewers) {
        const listing = page.locator(".provider-settings pre");
        if (active) await expect(listing).toContainText(route);
        else await expect(listing).not.toContainText(route);
        await expect(listing).toContainText("https://primary.example/v1");
        await expect(listing).not.toContainText("Bearer fixture");
      }
    }

    for (const page of viewers) {
      const settings = page.locator(".provider-settings");
      const id = settings.getByLabel("Provider ID");
      const input = settings.getByLabel("Provider configuration");
      const button = (name: string) => settings.getByRole("button", { name, exact: true });
      async function cancel(action: "Update" | "Disable") {
        const before = await operations();
        await button(action + " provider").click();
        await expect(settings.getByRole("status")).toHaveText(action + " local for this agent?");
        await button("Cancel").click();
        await expect(id).toHaveValue("local");
        // Wait for a fresh read at the adapter before asserting absence of a write.
        const summary = settings.locator("summary");
        await summary.click();
        await summary.click();
        await expect.poll(operations).toEqual([...before, "providers/list"]);
      }

      await id.fill("local");
      await input.fill(config);
      await cancel("Update");
      await checkBoth(false);
      await expect(input).toHaveValue(config);
      await button("Update provider").click();
      await button("Confirm update").click();
      await expect(input).toHaveValue("");
      await checkBoth(true);

      await id.fill("local");
      await cancel("Disable");
      await checkBoth(true);
      const other = (page === desktop ? web : desktop).locator(".provider-settings");
      await other.getByLabel("Provider ID").fill("local");
      await other.getByRole("button", { name: "Disable provider" }).click();
      await expect(other.getByText("Confirm disable")).toBeVisible();
      await button("Disable provider").click();
      await button("Confirm disable").click();
      await checkBoth(false);
      for (const panel of [settings, other]) {
        await expect(panel.getByText("Confirm disable")).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Disable provider" })).toBeDisabled();
      }
    }
    // Blank threads can switch agents without adding a handoff. Both adapters
    // deliberately return the same session ID.
    await web.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    for (const [reviewer, switcher, next] of [
      [desktop, web, "Codex"],
      [web, desktop, "Claude Code"],
    ] as const) {
      const settings = reviewer.locator(".provider-settings");
      await settings.getByLabel("Provider ID").fill("local");
      await settings.getByLabel("Provider configuration").fill(config);
      await settings.getByRole("button", { name: "Update provider" }).click();
      await expect(settings.getByText("Confirm update")).toBeVisible();
      await switcher.getByRole("button", { name: /^Select model,/ }).click();
      await switcher.getByRole("option", { name: next, exact: true }).click();
      await switcher.keyboard.press("Escape");
      await expect(reviewer.getByRole("dialog")).toHaveCount(0);
      for (const viewer of viewers)
        await expect(viewer.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
          "Select model, " + next,
        );
      await openProviders(switcher);
      await expect(switcher.getByRole("dialog")).toHaveAccessibleName(next + " account");
      await expect(switcher.getByLabel("Provider configuration")).toHaveValue("");
    }
    expect((await operations()).filter((op) => op !== "providers/list")).toEqual([
      "providers/set",
      "providers/disable",
      "providers/set",
      "providers/disable",
    ]);
  });
}
