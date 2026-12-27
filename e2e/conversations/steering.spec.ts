import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const directionInput = (page: Page) =>
  page.getByRole("textbox", { name: "Direction", exact: true });

test("live directions from Electron and web leave both viewers' queue and draft intact", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("steering.ts");
  await message(desktop).fill("Review tests");
  await button(desktop, "Send message").click();
  await expect(button(web, "Steer")).toBeVisible();
  await expect(message(desktop)).toHaveValue("");
  await message(desktop).fill("Follow up later");
  await button(desktop, "Queue message").click();
  await expect(message(desktop)).toHaveValue("");
  await message(desktop).fill("Save this draft");
  await expect(message(web)).toHaveValue("Save this draft");
  await web.setViewportSize({ width: 390, height: 780 });
  for (const [page, other, direction] of [
    [desktop, web, "Task from thread A takes priority"],
    [web, desktop, "Task from a linked computer"],
    [desktop, web, "Stopped"],
  ] as const) {
    await button(page, "Steer").click();
    const dialog = page.getByRole("dialog", { name: "Steer this turn" });
    await expect(button(page, "Send direction")).toBeDisabled();
    await directionInput(page).fill("Discard this");
    await button(page, "Cancel").click();
    await expect(dialog).toHaveCount(0);
    await button(page, "Steer").click();
    await directionInput(page).fill(direction);
    await button(page, "Send direction").click();
    await expect(dialog).toHaveCount(0);
    await expect(other.locator(".notice").filter({ hasText: direction })).toHaveText(
      "Direction accepted " + direction,
    );
    await expect(
      other.locator(".message.agent").filter({ hasText: "Review now covers " + direction }),
    ).toBeVisible();
    await expect(message(other)).toHaveValue("Save this draft");
    await expect(other.getByText("Follow up later", { exact: true })).toBeVisible();
  }
  await button(web, "Steer").click();
  await directionInput(web).fill("reject");
  await button(web, "Send direction").click();
  await expect(web.getByRole("alert")).toHaveText("The agent did not accept this direction.");
  await expect(directionInput(web)).toHaveValue("reject");
  await expect(directionInput(web)).toBeEditable();
  await expect(button(web, "Send direction")).toBeEnabled();
  await button(web, "Cancel").click();
  await button(desktop, "Stop").click();
  await expect(button(web, "Steer")).toHaveCount(0);
  await expect(message(web)).toHaveValue("Save this draft");
  await expect(button(web, "Resume queue")).toBeVisible();
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  const calls = log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(calls.map((call) => call.method)).toEqual([
    "session/prompt",
    "_session/steering",
    "_session/steering",
    "_session/steering",
    "_session/steering",
    "session/cancel",
  ]);
  expect(calls.slice(1, 5).map((call) => call.params.prompt[0].text)).toEqual([
    "Task from thread A takes priority",
    "Task from a linked computer",
    "Stopped",
    "reject",
  ]);
});
