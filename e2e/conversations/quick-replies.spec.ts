import { expect, type Page } from "@playwright/test";
import { readFile, writeFile, unlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { button } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
async function submit(page: Page, text: string) {
  const input = message(page);
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toHaveValue("");
}
async function next(page: Page) {
  await page
    .locator(".shortcuts")
    .getByRole("button", { name: /^New thread/ })
    .click();
  await expect(message(page)).toHaveValue("");
  await expect(page.locator(".center .question")).toHaveCount(0);
}

test("a lost answer receipt keeps a local copy without replaying it", async ({
  workspace,
  page,
}) => {
  let attempts = 0;
  const intercepted = Promise.withResolvers<() => Promise<void>>();
  await page.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let silence = false;
    socket.onMessage((frame) => {
      if (JSON.parse(String(frame)).command?.action?.type === "quickReply") {
        attempts++;
        silence = true;
        intercepted.resolve(() => socket.close({ code: 4001 }));
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (!silence) socket.send(frame);
    });
  });
  const trace = join(workspace.dir, "receipts.jsonl");
  const desktop = await workspace.open(peer, { TUKI_TEST_SIDE_TRACE: trace });
  await submit(desktop, "Choose a trail");
  await expect(desktop.locator(".question")).toContainText("Which trail?");
  await expect(page.locator(".question")).toContainText("Which trail?");
  await next(page);
  const sidebar = page.locator(".sidebar");
  const trigger = sidebar.getByRole("button", { name: "Answer in Choose a trail" });
  await trigger.click();
  await sidebar.getByRole("textbox", { name: "Answer in Choose a trail" }).fill("North");
  await button(page, "Answer").click();
  const disconnect = await intercepted.promise;
  await expect(desktop.locator(".question")).toHaveCount(0);
  await disconnect();
  await expect(sidebar.getByRole("button", { name: "Reply in Choose a trail" })).toBeVisible();
  await button(page, "Unsaved edits").click();
  const edits = page.getByRole("dialog", { name: "Unsaved edits" });
  await expect(edits).toContainText("Delivery unconfirmed");
  await expect(edits).toContainText("North");
  expect(attempts).toBe(1);
  expect((await readFile(trace, "utf8")).match(/"trail":"North"/g)).toHaveLength(1);
});

test.afterEach(async ({ workspace }) => {
  await rm(join(workspace.dir, ".hold-map"), { force: true });
});

for (const surface of ["sidebar", "Home"]) {
  test(
    surface + " replies to two other agents without touching the selected draft",
    async ({ workspace, page }) => {
      const gate = join(workspace.dir, ".hold-map");
      await writeFile(gate, "");
      const trace = join(workspace.dir, "receipts.jsonl");
      const desktop = await workspace.open(peer, { TUKI_TEST_SIDE_TRACE: trace });
      if (surface === "Home") {
        await desktop.keyboard.press("Control+Comma");
        await button(desktop, "Lab").click();
        await desktop.getByRole("switch", { name: "Home", exact: true }).click();
        await desktop.keyboard.press("Escape");
      }
      await submit(desktop, "Choose a trail");
      await expect(desktop.locator(".question")).toContainText("Which trail?");
      await message(desktop).fill("Original question draft");
      await next(desktop);
      await submit(desktop, "Check the path");
      await expect.poll(() => readFile(trace, "utf8")).toContain('"text":"Check the path"');
      await message(desktop).fill("Original destination draft");
      await next(desktop);
      await expect(desktop.locator(".center .crumb")).toContainText("New thread");
      await message(desktop).fill("Keep this draft");
      if (surface === "Home")
        await desktop.locator(".shortcuts").getByRole("button", { name: "Home" }).click();
      const list = desktop.locator(surface === "Home" ? ".home" : ".sidebar");
      const answer = list.getByRole("button", { name: "Answer in Choose a trail" });
      await answer.click();
      const editor = list.getByRole("textbox", { name: "Answer in Choose a trail" });
      await editor.fill("x");
      await list.getByRole("button", { name: "Answer", exact: true }).click();
      await expect(list.getByRole("alert")).toContainText("schema");
      await expect(editor).toHaveValue("x");
      await editor.fill("North");
      await list.getByRole("button", { name: "Answer", exact: true }).click();
      await expect(answer).toHaveCount(0);
      await list.getByRole("button", { name: "Queue message in Check the path" }).click();
      await list
        .getByRole("textbox", { name: "Queue message in Check the path" })
        .fill("Add a bridge");
      await list.getByRole("button", { name: "Queue message", exact: true }).click();
      await expect(list.locator(".row-editor")).toHaveCount(0);
      if (surface === "Home") await button(desktop, "Back to chat").click();
      await expect(message(desktop)).toHaveValue("Keep this draft");
      await unlink(gate);
      const rows = async () =>
        (await readFile(trace, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      await expect
        .poll(async () => (await rows()).filter((row) => row.text === "Add a bridge").length)
        .toBe(1);
      await page.locator(".thread-name").filter({ hasText: "Check the path" }).click();
      await expect(message(page)).toHaveValue("Original destination draft");
      await expect(page.locator(".center")).toContainText("Received: Add a bridge");
      await page.locator(".thread-name").filter({ hasText: "Choose a trail" }).click();
      await expect(message(page)).toHaveValue("Original question draft");
      await expect(message(desktop)).toHaveValue("Keep this draft");
      const all = await rows();
      const first = all.find((row) => row.text === "Choose a trail").peer;
      const second = all.find((row) => row.text === "Check the path").peer;
      expect(first).not.toBe(second);
      expect(all.filter((row) => row.answer)).toEqual([
        { peer: first, answer: { action: "accept", content: { trail: "North" } } },
      ]);
      expect(all.filter((row) => row.text === "Add a bridge")).toEqual([
        { peer: second, text: "Add a bridge" },
      ]);
    },
  );
}
