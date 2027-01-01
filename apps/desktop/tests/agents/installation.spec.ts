import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("registry browser only offers published agents and honors a cancelled install", async ({
  desktop: { page, app, button },
}) => {
  await app.evaluate(() => {
    globalThis.fetch = async (url) => {
      if (url !== "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json")
        throw new Error("Unexpected download");
      return Response.json({
        agents: [
          {
            id: "antigravity-acp",
            name: "Google Antigravity",
            version: "1.0.0",
            distribution: { npx: { package: "test-agent@1.0.0" } },
          },
          { id: "incompatible", name: "Unavailable agent", version: "1.0.0", distribution: {} },
        ],
      });
    };
  });
  await page.keyboard.press("Control+Comma");
  await button("Providers & accounts").click();
  await page.getByText("Add an agent", { exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Search agents" })).toBeVisible();
  await expect(button("Unavailable")).toBeDisabled();
  await page.getByRole("searchbox", { name: "Search agents" }).fill("antigravity");
  await expect(button("Unavailable")).toHaveCount(0);
  const review = app.waitForEvent("window");
  await button("Install").click();
  const dialog = await review;
  await expect(dialog.locator("dl")).toContainText("test-agent@1.0.0");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(button("Install")).toBeEnabled();
  await expect(page.getByText("Google Antigravity 1.0.0 installed.")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => window.tuki.agents.list())).toEqual([]);
  await expect(
    page.evaluate(() => window.tuki.agents.install("not-in-registry", "1.0.0")),
  ).rejects.toThrow(/Refresh the registry/);
  await expect(
    page.evaluate(() =>
      window.tuki.agents.account(
        { id: crypto.randomUUID(), workspace: "X", provider: "local-custom", browserAccess: false },
        { type: "account", method: null, logout: false },
      ),
    ),
  ).rejects.toThrow(/Open this folder/);
});
