import { expect } from "@playwright/test";
import { basename } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("MCP servers keep a project override separate from this computer", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Project actions for " + basename(workspace.dir)).click();
  await page.getByRole("menuitem", { name: "Project settings", exact: true }).click();
  await button("Permissions").click();
  await expect(page.getByLabel("Browser control for new threads")).toBeVisible();
  await button("MCP servers").click();
  await button("Add server").click();
  const form = page.locator(".mcp-settings form");
  await form.getByLabel("Name").fill("trails");
  await form.getByLabel("Public MCP endpoint").fill("https://example.org/mcp?key=private");
  await button("Add").click();
  await expect(page.locator(".mcp-settings").getByRole("alert")).toContainText(
    "without credentials",
  );
  await form.getByLabel("Public MCP endpoint").fill("https://example.org/mcp");
  await button("Add").click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Enabled", exact: true })).toBeChecked();
  const scope = page.getByLabel("MCP settings for");
  await scope.selectOption({ label: workspace.dir });
  const local = page.getByLabel("Enabled in this project");
  await expect(local).toBeChecked();
  // This controlled input changes only after the server commits the override.
  await local.click();
  await expect(local).not.toBeChecked();
  await scope.selectOption({ label: "This computer" });
  await expect(page.getByRole("checkbox", { name: "Enabled", exact: true })).toBeChecked();
  const shell = page.locator(".settings-shell");
  await shell.evaluate((el) => (el.style.width = "355px"));
  await expect(page.getByRole("navigation", { name: "Preferences" })).toBeHidden();
  expect(await shell.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Remove").click();
  await button("Confirm removal").click();
  await expect(page.getByText("No MCP servers added.")).toBeVisible();
});
