import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true, viewport: { width: 320, height: 700 } });

test("Lab updates open commands and workspace views across desktop and web", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const shortcuts = desktop.locator(".shortcuts button");
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  const command = (name: string) => desktop.getByRole("option", { name, exact: true });
  const feature = (name: string) => web.getByRole("switch", { name, exact: true });
  await expect(shortcuts).toHaveText([/^New thread/, /^Search/]);
  await prompt.fill("Keep this draft");
  await desktop.keyboard.press("Control+k");
  await expect(desktop.getByRole("option", { name: /^Settings/ })).toBeAttached();
  for (const name of [
    "Apps",
    "Workflows",
    "Scheduled tasks",
    "Toggle contexts",
    "Thread profiler",
  ]) {
    await expect(command(name)).toHaveCount(0);
  }

  await web.keyboard.press("Control+Comma");
  const lab = web.getByRole("region", { name: "Lab" });
  const expectLabOff = async () => {
    const names = [
      "Home",
      "Apps",
      "Workflows",
      "Scheduled tasks",
      "Contexts",
      "Thread profiler",
      "Pinned phrases",
    ];
    await expect(lab.getByRole("switch")).toHaveCount(names.length);
    for (const name of names) {
      await expect(lab.getByRole("switch", { name, exact: true, checked: false })).toHaveCount(1);
    }
  };
  await expect(lab).toHaveAccessibleDescription(/experimental.*edit files.*agent credits/);
  await expectLabOff();
  expect(await lab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await feature("Thread profiler").tap();
  await expect(feature("Thread profiler")).toBeChecked();
  await feature("Contexts").tap();
  await expect(feature("Contexts")).toBeChecked();
  await expect(feature("Contexts")).toBeInViewport({ ratio: 1 });
  await expect(shortcuts).toHaveText([/^New thread/, "Contexts", /^Search/]);
  await expect(command("Thread profiler")).toHaveCount(0);
  await expect(command("Scheduled tasks")).toHaveCount(0);
  await expect(command("Workflows")).toHaveCount(0);
  await command("Toggle contexts").click();
  await expect(desktop.getByRole("heading", { name: "Contexts" })).toBeVisible();
  await feature("Contexts").tap();
  await expect(prompt).toHaveValue("Keep this draft");
  await expect(desktop.getByRole("region", { name: "Contexts" })).toHaveCount(0);

  await feature("Scheduled tasks").tap();
  await desktop.getByRole("button", { name: "Scheduled tasks" }).click();
  await desktop.getByRole("button", { name: "New task" }).click();
  await desktop.getByLabel("Task name").fill("Check links");
  await desktop.getByLabel("Prompt", { exact: true }).fill("Check project links");
  await desktop.getByRole("button", { name: "Create task" }).click();
  await expect(desktop.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await desktop.keyboard.press("Control+Comma");
  await expect(desktop.getByRole("button", { name: /^Back to Scheduled tasks/ })).toBeVisible();
  await expect(desktop.getByRole("switch", { name: "Thread profiler" })).toBeChecked();
  await feature("Scheduled tasks").tap();
  await expect(desktop.getByRole("button", { name: /^Back to chat/ })).toBeVisible();
  await feature("Scheduled tasks").tap();
  await expect(desktop.getByRole("switch", { name: "Scheduled tasks" })).toBeChecked();
  await desktop.keyboard.press("Escape");
  await expect(prompt).toHaveValue("Keep this draft");
  await desktop.reload();
  await expect(shortcuts).toHaveText([/^New thread/, "Scheduled tasks", /^Search/]);
  await desktop.getByRole("button", { name: "Scheduled tasks" }).click();
  await expect(desktop.getByText("Check links", { exact: true })).toBeVisible();
  await expect(desktop.getByText("Paused", { exact: true })).toBeVisible();

  await web.getByRole("button", { name: "Restore defaults" }).tap();
  await web.getByRole("button", { name: "Reset settings" }).tap();
  await expectLabOff();
  await expect(shortcuts).toHaveText([/^New thread/, /^Search/]);
  await expect(prompt).toHaveValue("Keep this draft");

  await desktop.keyboard.press("Control+k");
  await expect(desktop.getByRole("option", { name: /^Settings/ })).toBeAttached();
  await expect(command("Apps")).toHaveCount(0);
  await feature("Apps").tap();
  await expect(feature("Apps")).toBeChecked();
  await expect(shortcuts).toHaveText([/^New thread/, "Apps", /^Search/]);
  await command("Apps").click();
  const library = desktop.getByRole("heading", { name: "My apps" });
  await expect(library).toBeVisible();
  await web.getByRole("button", { name: "Restore defaults" }).tap();
  await web.getByRole("button", { name: "Reset settings" }).tap();
  await expectLabOff();
  await expect(library).toHaveCount(0);
  await expect(shortcuts).toHaveText([/^New thread/, /^Search/]);
  await expect(prompt).toHaveValue("Keep this draft");
});
