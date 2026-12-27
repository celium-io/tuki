import { type Locator, type Page, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const users = (page: Page) => page.locator(".message.user .bubble");
async function send(page: Page, text: string) {
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill(text);
  await input.press("Enter");
}

test("a quota pause can be cancelled and retried with a different model", async ({
  page: web,
  workspace,
}) => {
  const log = join(workspace.dir, "requests");
  await writeFile(log + ".models", "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  await send(web, "quota switch");
  await button(desktop, "Resume at reset").click();
  await button(web, "Cancel automatic resume").click();
  await button(desktop, "Switch model").click();
  const hold = log + ".settings-hold";
  await writeFile(hold, "");
  const settings = log + ".settings";
  const requestedModel = async () => {
    const record = await readFile(settings, "utf8");
    return record.endsWith("\n") ? JSON.parse(record) : undefined;
  };
  // The adapter can create the file before its first record is visible.
  await writeFile(settings, "", { flag: "wx" });
  expect(await requestedModel()).toBeUndefined();
  await desktop.getByRole("option", { name: /Plus/ }).click();
  await expect.poll(requestedModel).toEqual({
    sessionId: "root",
    configId: "model",
    type: "id",
    value: "plus",
  });
  await desktop.keyboard.press("Escape");
  // The agent logs the request before confirming it. The new model replaces the retry ticket.
  const retry = button(web, "Retry now");
  await expect(retry).toBeDisabled();
  await rm(hold);
  await expect(button(web, "Select model, Claude Code, Plus")).toBeVisible();
  await retry.click();
  await expect(button(desktop, "Switch model")).toHaveCount(0);
  await expect
    .poll(async () =>
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row).prompt[0].text),
    )
    .toEqual(["quota switch", "quota switch"]);
  await expect(users(web)).toHaveCount(1);
});

test("ACP v1 offers web checkpoint forks without rewind", async ({ page: web, workspace }) => {
  const log = join(workspace.dir, "requests");
  await writeFile(log + ".v1", "");
  await writeFile(log + ".unsolicited", "");
  const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  await send(web, "checkpoint");
  await expect(desktop.getByText("Later answer", { exact: true })).toBeVisible();
  await button(web, "Thread menu").click();
  await web.getByRole("menuitem", { name: "Conversation checkpoints" }).click();
  const dialog = web.getByRole("dialog", { name: "Conversation checkpoints" });
  await expect(button(dialog, "Fork here")).toHaveCount(2);
  await expect(dialog).not.toContainText(/rewind/i);
  await button(dialog, "Close").click();
  await web.reload();
  await expect(web.getByText("Later answer", { exact: true })).toBeVisible();
  expect(existsSync(log + ".rewinds")).toBe(false);
});

for (const sender of ["Electron", "web"]) {
  test(
    "ACP v2 confirms rewind in " + sender + " and keeps both viewers in sync",
    async ({ page: web, workspace }) => {
      const log = join(workspace.dir, "requests");
      await writeFile(log + ".shared-id", "");
      const open = () => workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
      const desktop = await open();
      const page = sender === "Electron" ? desktop : web;
      await send(page, "checkpoint");
      for (const viewer of [web, desktop])
        await expect(viewer.getByText("Later answer", { exact: true })).toBeVisible();
      const dialog = page.getByRole("dialog", { name: "Conversation checkpoints" });
      const point = dialog.locator("section").filter({ hasText: "After / Saved answer" });
      async function chooseCheckpoint() {
        await button(page, "Thread menu").click();
        await page.getByRole("menuitem", { name: "Conversation checkpoints" }).click();
        await button(point, "Rewind here").click();
        await expect(button(point, "Confirm rewind")).toBeVisible();
      }
      await chooseCheckpoint();
      await button(dialog, "Close").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Later answer", { exact: true })).toBeVisible();
      expect(existsSync(log + ".rewinds")).toBe(false);
      await chooseCheckpoint();
      await button(point, "Confirm rewind").click();
      async function checkHistory(viewer: Page) {
        await expect(viewer.getByText("Saved answer", { exact: true })).toBeVisible();
        await expect(viewer.getByText("Later answer", { exact: true })).toHaveCount(0);
      }
      await checkHistory(desktop);
      await checkHistory(web);
      await workspace.close();
      await checkHistory(await open());
      await checkHistory(web);
      expect(JSON.parse(await readFile(log + ".rewinds", "utf8"))).toEqual({
        version: 2,
        params: { sessionId: "root", cursorId: "c" },
      });
    },
  );
}

test("ACP v2 delivery decisions survive a server restart and agree across Electron and web", async ({
  page: web,
  workspace,
}) => {
  const log = join(workspace.dir, "requests");
  const requests = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const open = () => workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
  let desktop = await open();
  await send(desktop, "retry");
  await expect(button(web, "Retry same prompt")).toBeVisible();
  await send(web, "queued");
  await expect(button(desktop, "Remove queued prompt")).toBeVisible();
  const [first] = await requests();
  expect(first.idempotencyKey).toBeTruthy();
  await workspace.close();

  desktop = await open();
  for (const page of [desktop, web]) {
    await expect(page.getByRole("alert")).toContainText("Retrying may run the prompt twice");
    await expect(button(page, "Resume queue")).toHaveCount(0);
    await expect(users(page)).toHaveText(["retry"]);
  }
  expect(await requests()).toEqual([first]);
  await writeFile(log + ".prompt", "");
  await button(web, "Retry same prompt").click();
  await expect(button(desktop, "Stop")).toBeVisible();
  for (const page of [desktop, web]) {
    await expect(button(page, "Retry same prompt")).toHaveCount(0);
    await expect(button(page, "Dismiss retry")).toHaveCount(0);
  }
  await expect.poll(requests).toEqual([first, first]);
  await rm(log + ".prompt");
  await expect(button(desktop, "Resume queue")).toBeVisible();
  await expect(users(web)).toHaveText(["retry"]);
  expect(await requests()).toEqual([first, first]);
  await button(desktop, "Resume queue").click();
  await expect(users(web)).toHaveText(["retry", "queued"]);
  await expect(button(web, "Stop")).toHaveCount(0);
  const sent = await requests();
  expect(sent).toHaveLength(3);
  expect(sent[2].prompt[0].text).toBe("queued");
  expect(sent[2].idempotencyKey).not.toBe(first.idempotencyKey);

  await send(web, "malformed");
  await expect(button(web, "Dismiss retry")).toBeVisible();
  await button(desktop, "Dismiss retry").click();
  await expect(button(web, "Retry same prompt")).toHaveCount(0);
  await web.reload();
  await expect(users(web)).toHaveText(["retry", "queued", "malformed"]);
  await expect(button(web, "Retry same prompt")).toHaveCount(0);
  expect((await requests()).map((r) => r.prompt[0].text)).toEqual([
    "retry",
    "retry",
    "queued",
    "malformed",
  ]);
});
