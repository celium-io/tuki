import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("review individual suggestions without changing the source draft", async ({
  workspace,
  page,
}) => {
  const launches: import("@tuki/protocol").SuggestionLaunch[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const { command } = JSON.parse(String(payload));
      if (command?.type === "launchSuggestion") launches.push(command.suggestion);
    }),
  );
  const desktop = await workspace.open(peer);
  await message(desktop).fill("Suggest five improvements for the map");
  await button(desktop, "Send message").click();
  await expect(page.getByText("Save favorite walks")).toBeVisible();
  await message(page).fill("My separate question");
  await expect(message(desktop)).toHaveValue("My separate question");
  const choose = button(page, "Choose suggestions");
  await choose.click();
  const item = (name: string) => page.getByRole("group", { name, exact: true });
  const first = item("1. Add bike routes"),
    second = item("2. Show nearby parks"),
    last = item("5. Save favorite walks");
  await first.getByRole("checkbox").check();
  await first.getByLabel("Prompt").fill("Cancelled route");
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").click();
  await expect(first.getByLabel("Prompt")).toHaveValue("Cancelled route");
  await button(page, "Cancel").click();
  await button(page, "Discard changes").click();
  await expect(message(desktop)).toHaveValue("My separate question");
  await expect(choose).toBeFocused();
  await choose.click();
  for (const field of [first, second, last]) await field.getByRole("checkbox").check();
  await expect(first.getByLabel("Prompt")).toHaveValue(
    /^Add bike routes\n\nSuggested in the conversation/,
  );
  await expect(first.getByLabel("Model")).toHaveValue("demo");
  await page.getByLabel("Model for selected").selectOption({ label: "Other" });
  await expect(last.getByLabel("Model")).toHaveValue("other");
  await page.getByLabel("Model for selected").selectOption({ label: "Demo" });
  await page.getByLabel("Isolate selected checkouts").check();
  await expect(second.getByLabel("Isolated checkout")).toBeChecked();
  await page.getByLabel("Isolate selected checkouts").uncheck();
  await first.getByLabel("Prompt").fill("Plan safe cycling routes");
  await first.getByLabel("Model").selectOption("other");
  await second.getByLabel("Isolated checkout").check();
  await second.getByLabel("Branch name").fill("map-parks");
  const start = button(page, "Start 3 threads");
  await expect(start).toBeDisabled();
  await page.getByLabel(/I reviewed the selected/).check();
  await last.getByLabel("Prompt").fill("Save walks offline");
  await expect(start).toBeDisabled();
  await page.getByLabel(/I reviewed the selected/).check();
  await button(desktop, "Choose suggestions").click();
  const competing = desktop.getByRole("group", { name: "1. Add bike routes" });
  await competing.getByRole("checkbox").check();
  await competing.getByLabel("Isolated checkout").check();
  await competing.getByLabel("Branch name").fill("family-trails");
  await competing.getByLabel("Prompt").fill("Plan rides for children");
  expect(launches).toHaveLength(0);
  await start.click();
  await expect(first.getByText("Created")).toBeVisible();
  await expect(last.getByText("Created")).toBeVisible();
  await expect(second.getByRole("alert")).toBeVisible();
  const copy = competing.getByLabel("Your unsent prompt");
  await expect(copy).toHaveValue("Plan rides for children");
  await expect(copy).not.toBeEditable();
  const branch = competing.getByLabel("Your unsent branch name");
  await expect(branch).toHaveValue("family-trails");
  await expect(branch).not.toBeEditable();
  await desktop.keyboard.press("Tab");
  await expect(branch).toBeFocused();
  await desktop.keyboard.press("Shift+Tab");
  await expect(copy).toBeFocused();
  await desktop.keyboard.press("Escape");
  await button(desktop, "Keep editing").click();
  await expect(copy).toHaveValue("Plan rides for children");
  await expect(branch).toHaveValue("family-trails");
  await button(desktop, "Cancel").click();
  await button(desktop, "Discard changes").click();
  await second.getByLabel("Isolated checkout").uncheck();
  await page.getByLabel(/I reviewed the selected/).check();
  await button(page, "Retry failed").click();
  await expect(second.getByText("Created")).toBeVisible();
  expect(launches.map((s) => s.branch)).toEqual([undefined, "map-parks", undefined, undefined]);
  expect(launches.map((s) => [s.line, s.prompt, s.isolated, s.model])).toEqual([
    [3, "Plan safe cycling routes", false, "other"],
    [4, expect.stringMatching(/^Show nearby parks\n\nSuggested/), true, "demo"],
    [7, "Save walks offline", false, "demo"],
    [4, expect.stringMatching(/^Show nearby parks\n\nSuggested/), false, "demo"],
  ]);
  await button(page, "Close").click();
  await expect(page.locator(".reply-created button")).toHaveCount(3);
  await expect(message(page)).toHaveValue("My separate question");
  await expect(message(desktop)).toHaveValue("My separate question");
  await choose.click();
  await expect(page.getByText("Created", { exact: true })).toHaveCount(3);
  await expect(item("3. Highlight hills").getByRole("checkbox")).not.toBeChecked();
  await expect(item("4. Mark water stops").getByRole("checkbox")).not.toBeChecked();
});

test("ACP v2 confirms the chosen model before the first prompt and skips unchecked edits", async ({
  workspace,
  page,
}) => {
  const log = join(workspace.dir, "requests");
  const settings = log + ".settings";
  const gate = log + ".settings-hold";
  await writeFile(log + ".models", "");
  await writeFile(settings, "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  await message(desktop).fill("Suggest a route");
  await message(desktop).press("Enter");
  await button(page, "Choose suggestions").click();
  const skipped = page.getByRole("group", { name: "1. Follow the river" });
  const check = skipped.getByRole("checkbox", { name: "1. Follow the river" });
  await check.check();
  await skipped.getByLabel("Prompt").fill("Keep this for a later ride");
  await check.uncheck();
  const chosen = page.getByRole("group", { name: "2. Cross the bridge" });
  await chosen.getByRole("checkbox").check();
  await chosen.getByLabel("Model").selectOption("plus");
  await page.getByLabel(/I reviewed the selected/).check();
  const requests = async () =>
    (await readFile(log, "utf8"))
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line).prompt.at(-1).text);
  await writeFile(gate, "");
  try {
    await button(page, "Start 1 thread").click();
    await expect(chosen.getByText("Created")).toBeVisible();
    await expect
      .poll(async () => {
        const record = await readFile(settings, "utf8");
        return record.endsWith("\n") ? JSON.parse(record) : undefined;
      })
      .toMatchObject({ configId: "model", value: "plus" });
    expect(await requests()).toEqual(["Suggest a route"]);
  } finally {
    await rm(gate);
  }
  await expect
    .poll(requests)
    .toEqual(["Suggest a route", expect.stringMatching(/^Cross the bridge\n\nSuggested/)]);
  await button(page, "Close").click();
  await button(page, "Keep editing").click();
  const copy = skipped.getByLabel("Your unsent prompt");
  await expect(copy).toHaveValue("Keep this for a later ride");
  await expect(copy).not.toBeEditable();
  await expect(check).not.toBeChecked();
});

test("intermediate steps are available through reply actions only", async ({ page, workspace }) => {
  const desktop = await workspace.open(peer);
  await message(desktop).fill(
    "Plan\n\n1. **Add tests** for `convert()`\n2. Check logs\n\nThen deploy.",
  );
  await message(desktop).press("Enter");
  await page.getByText("Reply actions").click();
  await expect(button(page, "Choose suggestions")).toHaveCount(0);
  await button(page, "Start threads from earlier items").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("strong")).toHaveText("Add tests");
  await expect(dialog.locator("code")).toHaveText("convert()");
  await expect(dialog.getByText("Select a suggestion to start")).toBeVisible();
  await dialog.getByRole("checkbox", { name: "1. Add tests for convert()" }).check();
  await expect(dialog.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    /^Add tests for convert\(\)\n/,
  );
});
