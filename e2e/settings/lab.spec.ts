import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true, viewport: { width: 320, height: 700 } });

test("Lab updates open commands and workspace views across desktop and web", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const shortcuts = async (...features: string[]) => {
    const buttons = desktop.locator(".shortcuts button");
    const labels = ["Search", ...features, "New thread"];
    await expect(buttons).toHaveCount(labels.length);
    for (const [i, label] of labels.entries())
      await expect(buttons.nth(i)).toHaveAttribute("aria-label", label);
  };
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  const query = desktop.getByRole("combobox", { name: "Commands and threads" });
  const command = (name: string) => desktop.getByRole("option", { name, exact: true });
  const feature = (name: string) => web.getByRole("switch", { name, exact: true });
  await shortcuts();
  await prompt.fill("Keep this draft");
  await desktop.keyboard.press("Control+k");
  await query.fill("Settings");
  await expect(desktop.getByRole("option", { name: /^Settings/ })).toBeAttached();
  for (const name of [
    "Apps",
    "Workflows",
    "Scheduled tasks",
    "Toggle contexts",
    "Thread profiler",
  ]) {
    await query.fill(name);
    await expect(command(name)).toHaveCount(0);
  }

  await expect(web.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await web.keyboard.press("Control+Comma");
  await expect(web.getByRole("navigation", { name: "Preferences" })).toBeVisible();
  const search = web.getByRole("searchbox", { name: "Search settings" });
  const back = web.getByRole("button", { name: /^Back to chat/ });
  const [searchBox, backBox] = await Promise.all([search.boundingBox(), back.boundingBox()]);
  expect(searchBox!.height).toBeGreaterThanOrEqual(44);
  expect(backBox!.height).toBeGreaterThanOrEqual(44);
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(searchBox!.x);
  expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(320);
  const threads = web.getByRole("button", { name: "Threads", exact: true });
  expect((await threads.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await threads.tap();
  const model = web.getByRole("button", { name: "Default model", exact: true });
  await expect(model).toBeVisible();
  expect((await model.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await model.tap();
  const picker = web.getByRole("dialog", { name: "Default model" });
  await expect(picker.getByPlaceholder("Search models")).toBeVisible();
  expect(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await picker.getByRole("button", { name: "Done" }).tap();
  expect(
    await web.locator(".settings-shell main").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await web.getByRole("button", { name: "All settings" }).tap();
  await web.getByRole("button", { name: "Lab", exact: true }).click();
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
  await expect(lab).not.toHaveAccessibleDescription(/agent credits/);
  for (const name of ["Workflows", "Scheduled tasks"]) {
    await expect(lab.getByRole("button", { name: name + " warning" })).toHaveAccessibleDescription(
      /edit files and use agent credits unattended/,
    );
  }
  await expectLabOff();
  await expect(lab.getByText("Run agents and project actions in sequence.")).toBeVisible();
  await lab.getByRole("button", { name: "Workflows warning" }).tap();
  await expect(web.getByRole("tooltip")).toContainText("Finish or cancel active runs");
  await web.keyboard.press("Escape");
  await expect(web.getByRole("tooltip")).toHaveCount(0);
  await expect(feature("Workflows")).not.toBeChecked();
  expect(await lab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await feature("Thread profiler").tap();
  await expect(feature("Thread profiler")).toBeChecked();
  await feature("Contexts").tap();
  await expect(feature("Contexts")).toBeChecked();
  await expect(feature("Contexts")).toBeInViewport({ ratio: 1 });
  await shortcuts("Contexts");
  await query.fill("Thread profiler");
  await expect(command("Thread profiler")).toHaveCount(0);
  await query.fill("Scheduled tasks");
  await expect(command("Scheduled tasks")).toHaveCount(0);
  await query.fill("Workflows");
  await expect(command("Workflows")).toHaveCount(0);
  await query.fill("Toggle contexts");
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
  await desktop.getByRole("button", { name: "Lab", exact: true }).click();
  await expect(desktop.getByRole("button", { name: /^Back to Scheduled tasks/ })).toBeVisible();
  await expect(desktop.getByRole("switch", { name: "Thread profiler" })).toBeChecked();
  await feature("Scheduled tasks").tap();
  await expect(desktop.getByRole("button", { name: /^Back to chat/ })).toBeVisible();
  await feature("Scheduled tasks").tap();
  await expect(desktop.getByRole("switch", { name: "Scheduled tasks" })).toBeChecked();
  await desktop.keyboard.press("Escape");
  await expect(prompt).toHaveValue("Keep this draft");
  await desktop.reload();
  await shortcuts("Scheduled tasks");
  await desktop.getByRole("button", { name: "Scheduled tasks" }).click();
  await expect(desktop.getByText("Check links", { exact: true })).toBeVisible();
  await expect(desktop.getByText("Paused", { exact: true })).toBeVisible();

  await web.getByRole("button", { name: "All settings" }).tap();
  await web.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await web.getByRole("button", { name: "Restore defaults" }).tap();
  await web.getByRole("button", { name: "Reset settings" }).tap();
  await web.getByRole("button", { name: "All settings" }).tap();
  await web.getByRole("button", { name: "Lab", exact: true }).click();
  await expectLabOff();
  await shortcuts();
  await expect(prompt).toHaveValue("Keep this draft");

  await desktop.keyboard.press("Control+k");
  await query.fill("Settings");
  await expect(desktop.getByRole("option", { name: /^Settings/ })).toBeAttached();
  await query.fill("Apps");
  await expect(command("Apps")).toHaveCount(0);
  await feature("Apps").tap();
  await expect(feature("Apps")).toBeChecked();
  await shortcuts("Apps");
  await command("Apps").click();
  const library = desktop.getByRole("heading", { name: "My apps" });
  await expect(library).toBeVisible();
  await web.getByRole("button", { name: "All settings" }).tap();
  await web.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await web.getByRole("button", { name: "Restore defaults" }).tap();
  await web.getByRole("button", { name: "Reset settings" }).tap();
  await web.getByRole("button", { name: "All settings" }).tap();
  await web.getByRole("button", { name: "Lab", exact: true }).click();
  await expectLabOff();
  await expect(library).toHaveCount(0);
  await shortcuts();
  await expect(prompt).toHaveValue("Keep this draft");
});

test("Apps refreshes the library after losing a write reply without creating a second draft", async ({
  page: web,
  workspace,
}) => {
  let writes = 0;
  let readsAfterLoss = 0;
  let dropped = false;
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let write: number | undefined;
    const reconnected = dropped;
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.type === "apps") {
        if (command.action.type === "createDraft") {
          writes++;
          if (!dropped) write = id;
        }
        if (reconnected && command.action.type === "list") readsAfterLoss++;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      const { id, error } = JSON.parse(String(frame));
      if (write !== undefined && id === write && error === undefined) {
        dropped = true;
        void socket.close();
      } else socket.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  await desktop.evaluate(() =>
    window.tuki.remote.request({ type: "preferences", changes: { labApps: true } }),
  );
  await web.keyboard.press("Control+k");
  await web.getByRole("combobox", { name: "Commands and threads" }).fill("Apps");
  await web.getByRole("option", { name: "Apps", exact: true }).click();
  await expect(web.getByRole("heading", { name: "Create your first app" })).toBeVisible();
  const outcome = await web.evaluate(() =>
    window.tuki.remote
      .request({
        type: "apps",
        action: {
          type: "createDraft",
          name: "Field notes",
          layout: "list",
          fields: [{ id: "title", label: "Title", required: true, kind: { type: "text" } }],
        },
      })
      .then(
        () => "accepted",
        (error) => String(error),
      ),
  );
  expect(outcome).toMatch(/Disconnected/);
  await expect.poll(() => readsAfterLoss).toBeGreaterThan(0);
  await expect(web.getByRole("button", { name: /Field notes.*Unpublished draft/ })).toHaveCount(1);
  const apps = await desktop.evaluate(() =>
    window.tuki.remote.request({ type: "apps", action: { type: "list", after: null } }),
  );
  expect(apps.map((app) => app.name)).toEqual(["Field notes"]);
  expect(writes).toBe(1);
});
