import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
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
  await expect(first.getByLabel("Prompt")).toHaveValue("1. Add bike routes");
  await first.getByLabel("Prompt").fill("Plan safe cycling routes");
  await first.getByLabel("Model").selectOption("other");
  await first.getByLabel("Reviewed").check();
  await second.getByLabel("Isolated checkout").check();
  await second.getByLabel("Reviewed").check();
  const start = button(page, "Start 3 threads");
  await expect(start).toBeDisabled();
  await last.getByLabel("Reviewed").check();
  await last.getByLabel("Prompt").fill("Save walks offline");
  await expect(start).toBeDisabled();
  await last.getByLabel("Reviewed").check();
  await button(desktop, "Choose suggestions").click();
  const competing = desktop.getByRole("group", { name: "1. Add bike routes" });
  await competing.getByRole("checkbox").check();
  await competing.getByLabel("Prompt").fill("Plan rides for children");
  expect(launches).toHaveLength(0);
  await start.click();
  await expect(first.getByText("Created")).toBeVisible();
  await expect(last.getByText("Created")).toBeVisible();
  await expect(second.getByRole("alert")).toBeVisible();
  const copy = competing.getByLabel("Your unsent prompt");
  await expect(copy).toHaveValue("Plan rides for children");
  await expect(copy).not.toBeEditable();
  await desktop.keyboard.press("Tab");
  await desktop.keyboard.press("Shift+Tab");
  await expect(copy).toBeFocused();
  await desktop.keyboard.press("Escape");
  await button(desktop, "Keep editing").click();
  await expect(copy).toHaveValue("Plan rides for children");
  await button(desktop, "Cancel").click();
  await button(desktop, "Discard changes").click();
  await second.getByLabel("Isolated checkout").uncheck();
  await second.getByLabel("Reviewed").check();
  await button(page, "Retry failed").click();
  await expect(second.getByText("Created")).toBeVisible();
  expect(launches.map((s) => [s.line, s.prompt, s.isolated, s.model])).toEqual([
    [3, "Plan safe cycling routes", false, "other"],
    [4, "2. Show nearby parks", true, null],
    [7, "Save walks offline", false, null],
    [4, "2. Show nearby parks", false, null],
  ]);
  await button(page, "Close").click();
  await expect(message(page)).toHaveValue("My separate question");
  await expect(message(desktop)).toHaveValue("My separate question");
  await choose.click();
  await expect(page.getByText("Created", { exact: true })).toHaveCount(3);
  await expect(item("3. Highlight hills").getByRole("checkbox")).not.toBeChecked();
  await expect(item("4. Mark water stops").getByRole("checkbox")).not.toBeChecked();
});
