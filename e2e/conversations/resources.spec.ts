import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("an agent saves a project file and both viewers see its dismissal after restart", async ({
  workspace,
  page: web,
}) => {
  const file = join(workspace.dir, "guide.md");
  await writeFile(file, "Take the lakeside trail.");
  const desktop = await workspace.open(peer);
  const resources = (page: Page) =>
    page.getByRole("button", { name: /^Linked resources in / }).first();
  const dialog = (page: Page) => page.getByRole("dialog", { name: "Linked resources" });
  await desktop
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await resources(web).click();
  await expect(dialog(web)).toContainText("Issues and pull requests appear");
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  // Agent writes are refused until the session reports its settings.
  await message.fill("hello");
  await message.press("Enter");
  await expect(desktop.getByText("Received: hello", { exact: true })).toBeVisible();
  await expect(message).toHaveValue("");
  await message.fill(
    "tuki:" +
      JSON.stringify({
        name: "tuki_project_resources",
        arguments: {
          action: "save",
          category: "file",
          title: "Route guide",
          description: "Weekend walks",
          target: "guide.md",
        },
      }),
  );
  await message.press("Enter");
  await expect(dialog(web).getByText("Route guide")).toBeVisible();
  await resources(desktop).click();
  await dialog(desktop).getByText("Route guide").click();
  await expect(dialog(desktop).locator("pre")).toHaveText("Take the lakeside trail.");
  await dialog(desktop).getByRole("button", { name: "Back to resources" }).click();
  await dialog(web).getByRole("button", { name: "Dismiss Route guide" }).click();
  await dialog(web).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(web).getByText("Route guide")).toBeVisible();
  await dialog(web).getByRole("button", { name: "Dismiss Route guide" }).click();
  await dialog(web).getByRole("button", { name: "Dismiss", exact: true }).click();
  for (const page of [web, desktop])
    await expect(dialog(page)).toContainText("Issues and pull requests appear");
  await workspace.close();
  const reopened = await workspace.open(peer);
  await resources(reopened).click();
  await expect(dialog(reopened)).toContainText("Issues and pull requests appear");
  expect(await readFile(file, "utf8")).toBe("Take the lakeside trail.");
});
