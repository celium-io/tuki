import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";
import { openPhone } from "../fixtures/phone-browser.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const directionInput = (page: Page) =>
  page.getByRole("textbox", { name: "Direction", exact: true });

test("Send now preserves neighbors, shortcuts invert the default and Clear reviews changes", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("steering.ts");
  const box = message(desktop);
  await box.fill("Review the release notes");
  await box.press("Enter");
  await expect(button(desktop, "Steer")).toBeVisible();
  for (const text of ["Check the examples", "Use the new title", "Verify the links"]) {
    await expect(box).toHaveValue("");
    await box.fill(text);
    await box.press("Enter");
  }
  await expect(box).toHaveValue("");
  await web.setViewportSize({ width: 390, height: 780 });
  const rows = web.locator(".queue-summary");
  await expect(rows).toHaveCount(3);
  await expect(button(web, "Send now, 2")).toBeInViewport();
  await web
    .locator(".composer-area")
    .last()
    .screenshot({ path: test.info().outputPath("queue-phone.png") });
  await desktop
    .locator(".composer-area")
    .last()
    .screenshot({ path: test.info().outputPath("queue-desktop.png") });
  await web.setViewportSize({ width: 1280, height: 800 });
  const area = web.locator(".composer-area").last();
  await area.evaluate((el) => (el.style.width = "340px"));
  expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await area.screenshot({ path: test.info().outputPath("queue-split.png") });
  await area.evaluate((el) => el.style.removeProperty("width"));
  await web.setViewportSize({ width: 390, height: 780 });
  await button(web, "Send now, 2").click();
  await expect(rows).toHaveText(["Check the examples", "Verify the links"]);
  await expect(desktop.locator(".notice").filter({ hasText: "Use the new title" })).toHaveCount(1);
  await box.fill("Prefer short examples");
  await box.press("Control+Enter");
  await expect(box).toHaveValue("");
  await expect(rows).toHaveCount(2);
  await button(desktop, "Settings").click();
  await desktop.getByRole("searchbox", { name: "Search settings" }).fill("steer");
  await desktop.getByRole("button", { name: /While the agent works/ }).click();
  const field = desktop.locator('[data-setting="delivery"]');
  await expect(field).toBeFocused();
  const delivery = desktop.getByRole("group", { name: "While the agent works" });
  await expect(delivery.getByRole("button", { name: "Queue" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const steer = delivery.getByRole("button", { name: "Steer" });
  await steer.click();
  await expect(steer).toHaveAttribute("aria-pressed", "true");
  await field.screenshot({
    path: test.info().outputPath("queue-settings.png"),
  });
  await desktop.getByRole("button", { name: /Back to chat/ }).click();
  await box.fill("Follow the guide");
  await expect(button(desktop, "Steer with message")).toBeEnabled();
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(rows).toHaveCount(2);
  await button(web, "Clear queue").click();
  await box.fill("Review the footer");
  await box.press("Control+Enter");
  await expect(box).toHaveValue("");
  const dialog = web.getByRole("dialog", { name: "Clear queue?" });
  await expect(dialog).toContainText("The queue changed");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveText(["Check the examples", "Verify the links", "Review the footer"]);
  await button(web, "Clear queue").click();
  await button(web, "Remove 3 messages").click();
  await expect(desktop.locator(".queue-summary")).toHaveCount(0);
  await expect(button(desktop, "Stop")).toBeVisible();
  await web.keyboard.press("Control+Comma");
  await button(web, "Chat & dictation").click();
  const shared = web.locator('[data-setting="delivery"]');
  await expect(shared.getByRole("button", { name: "Steer" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await shared.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  expect(
    log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .map((r) => [r.method, r.params.prompt[0].text]),
  ).toEqual([
    ["session/prompt", "Review the release notes"],
    ["_session/steering", "Use the new title"],
    ["_session/steering", "Prefer short examples"],
    ["_session/steering", "Follow the guide"],
  ]);
});

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });

  test("phone shortcuts keep modified Enter for the default and add Shift to steer", async ({
    workspace,
    context,
  }) => {
    const phone = await context.newPage();
    const { desktop, close } = await openPhone(
      { open: (_, options) => workspace.open("steering.ts", options) },
      phone,
    );
    try {
      const box = message(phone);
      await expect(box).toHaveAttribute("enterkeyhint", "enter");
      await box.fill("Review the guide");
      await box.press("Control+Enter");
      await expect(button(phone, "Steer")).toBeVisible();
      await expect(box).toHaveValue("");
      await box.fill("Wait for the review");
      await box.press("Control+Enter");
      const queue = desktop.locator(".queue-summary");
      await expect(queue).toHaveText(["Wait for the review"]);
      await expect(box).toHaveValue("");
      await box.fill("Start with the title");
      await box.press("Control+Shift+Enter");
      await expect(box).toHaveValue("");
      await expect(
        desktop.locator(".notice").filter({ hasText: "Start with the title" }),
      ).toHaveCount(1);
      await expect(queue).toHaveText(["Wait for the review"]);
      const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
      expect(
        log
          .trim()
          .split("\n")
          .map((line) => {
            const entry = JSON.parse(line);
            return [entry.method, entry.params.prompt[0].text];
          }),
      ).toEqual([
        ["session/prompt", "Review the guide"],
        ["_session/steering", "Start with the title"],
      ]);
    } finally {
      await close();
    }
  });
});

test("losing the Send now reply reconciles a single injection after reconnect", async ({
  workspace,
  page,
}) => {
  let attempts = 0;
  let dropped = false;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    let waiting: number | undefined;
    socket.onMessage((frame) => {
      const { command, id } = JSON.parse(String(frame));
      if (command?.action?.type === "steerQueued") {
        waiting = id;
        attempts++;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (waiting === undefined) return socket.send(frame);
      if (JSON.parse(String(frame)).id === waiting) {
        dropped = true;
        void server.close({ code: 4001 });
        void socket.close({ code: 4001 });
      }
    });
  });
  const desktop = await workspace.open("steering.ts");
  await message(desktop).fill("Start review");
  await button(desktop, "Send message").click();
  await expect(button(page, "Steer")).toBeVisible();
  for (const text of ["First", "Middle", "Last"]) {
    await expect(message(desktop)).toHaveValue("");
    await message(desktop).fill(text);
    await button(desktop, "Queue message").click();
  }
  await expect(page.locator(".queue-summary")).toHaveCount(3);
  await button(page, "Send now, 2").click();
  await expect.poll(() => dropped).toBe(true);
  for (const viewer of [desktop, page]) {
    await expect(viewer.locator(".queue-summary")).toHaveText(["First", "Last"]);
    await expect(
      viewer.locator(".notice").filter({ hasText: "Direction accepted Middle" }),
    ).toHaveCount(1);
  }
  expect(attempts).toBe(1);
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  expect(
    log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).method),
  ).toEqual(["session/prompt", "_session/steering"]);
});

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
