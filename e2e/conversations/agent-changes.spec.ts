import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("review agent changes from another viewer without losing later edits", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await desktop
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string) {
    await prompt.fill(text);
    await prompt.press("Enter");
    await expect(prompt).toHaveValue("");
  }
  const changes = (page: Page) => page.getByRole("region", { name: "Agent changes" });
  await send("Check the trail");
  await expect(desktop.getByText("Received: Check the trail", { exact: true })).toBeVisible();
  await desktop.evaluate(() =>
    window.tuki.remote.request({ type: "preferences", changes: { labScheduledTasks: true } }),
  );
  await send(
    "tuki:" +
      JSON.stringify({
        name: "tuki_settings_update",
        arguments: { fontSize: 22, sendKey: "mod-enter" },
      }),
  );
  for (const page of [web, desktop]) {
    await expect(changes(page)).toContainText("22 px");
    await expect(changes(page)).toContainText("Check the trail");
  }
  await changes(web).getByRole("button", { name: "Undo Send shortcut" }).click();
  await expect(changes(desktop)).not.toContainText("Send shortcut");
  await changes(desktop).getByRole("button", { name: "Undo Chat size" }).click();
  await expect(changes(web)).toHaveCount(0);
  await send(
    "tuki:" +
      JSON.stringify({
        name: "schedule_task",
        arguments: {
          name: "Check changes",
          prompt: "identify",
          timing: { type: "interval", minutes: 1 },
        },
      }),
  );
  await expect(changes(web)).toContainText("Every minute");
  await changes(web).getByRole("button", { name: "Delete" }).click();
  await changes(web).getByRole("button", { name: "Cancel" }).click();
  await changes(desktop).getByRole("button", { name: "Pause" }).click();
  await expect(changes(web)).toHaveCount(0);
  await web.reload();
  await expect(web.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await expect(changes(web)).toHaveCount(0);
  await web.getByRole("button", { name: "Scheduled tasks", exact: true }).click();
  const schedule = web.getByRole("article").filter({ hasText: "Check changes" });
  await expect(schedule).toContainText("Paused");
  await expect(schedule.getByRole("button", { name: "Check the trail" })).toBeVisible();
});
