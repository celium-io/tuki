import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test, type ScriptedWorkspace } from "../fixtures/scripted-workspace.ts";
import { button } from "../fixtures/phone-browser.ts";

const main = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const side = (page: Page) => page.getByRole("textbox", { name: "Side message" });

async function garden(workspace: ScriptedWorkspace, page: Page) {
  const log = join(workspace.dir, "prompts.jsonl");
  await workspace.open(peer, { TUKI_TEST_MODEL_TRACE: log });
  await page.setViewportSize({ width: 1440, height: 920 });
  await button(page, "New project").click();
  await page.getByLabel("Project name").fill("Atlas");
  await button(page, "Create project").click();
  await expect(page.locator(".welcome-project")).toContainText("Atlas", { ignoreCase: true });
  await main(page).fill("Revise the garden twice");
  await main(page).press("Enter");
  await expect(page.getByText("Updated the garden notes.", { exact: true })).toBeVisible();
  await expect(main(page)).toHaveValue("");
  const prompts = async (): Promise<{ peer: number; text: string }[]> =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((call) => call.method === "session/prompt")
      .map(({ peer, params }) => ({ peer, text: params.prompt[0].text }));
  return { prompts };
}

// Let all live patches through while holding just the matching acknowledgement.
// For a lost connection, hide even the patches until the fresh snapshot.
async function intercept(page: Page, mode: "delay" | "summary" | "delivered" | "undelivered") {
  const held = Promise.withResolvers<() => void>();
  const received = Promise.withResolvers<void>();
  let requests = 0;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    const updates: (() => void)[] = [];
    let id: number | undefined;
    const disconnect = () => {
      void server.close({ code: 4001 });
      void socket.close({ code: 4001 });
    };
    socket.onMessage((frame) => {
      const packet = JSON.parse(String(frame));
      if (packet.command?.type === "newSideChat" && packet.command.command && ++requests === 1) {
        id = packet.id;
        if (mode === "undelivered") return disconnect();
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (id !== undefined) {
        const packet = JSON.parse(String(frame));
        if (mode === "summary" && packet.view) {
          updates.push(() => socket.send(frame));
          return;
        }
        if (packet.id === id) {
          if (mode === "delivered") return disconnect();
          received.resolve();
          if (mode === "summary") {
            socket.send(frame);
            held.resolve(() => {
              id = undefined;
              for (const send of updates) send();
            });
            return;
          }
          held.resolve(() => socket.send(frame));
          return;
        }
        if (mode === "delivered") return;
      }
      socket.send(frame);
    });
  });
  return {
    received: received.promise,
    release: async () => (await held.promise)(),
    requests: () => requests,
  };
}

test("a reply ahead of its summary leaves the main editor and conflicting text accessible", async ({
  workspace,
  page,
}) => {
  const route = await intercept(page, "summary");
  await garden(workspace, page);
  await page.setViewportSize({ width: 390, height: 844 });
  await main(page).fill("/side Review pine");
  await main(page).press("Enter");
  await route.received;
  // The command still occupies this revision. A replacement before the clear
  // conflicts with the server edit and must remain available as a local copy.
  await expect(main(page)).toHaveValue("/side Review pine");
  await main(page).fill("Follow the creek");
  await route.release();
  await expect(button(page, "Open side chat")).toBeVisible();
  await expect(main(page)).toBeFocused();
  await expect(side(page)).toHaveCount(0);
  await page.getByText(/Unsynced text/).click();
  await expect(page.getByText("Follow the creek", { exact: true })).toBeVisible();
});

test("a delayed side question leaves the complete next message with the main agent", async ({
  workspace,
  page,
}) => {
  const route = await intercept(page, "delay");
  const { prompts } = await garden(workspace, page);
  await main(page).fill("/side Review pine");
  await main(page).press("Enter");
  await expect(main(page)).toHaveValue("");
  await main(page).fill("Main note");
  await route.release();
  await expect(button(page, "Open side chat")).toBeVisible();
  await expect(main(page)).toBeFocused();
  await page.keyboard.type(" next line");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Received: Main note next line")).toBeVisible();
  await button(page, "Open side chat").click();
  await expect(page.locator(".side-view .message.agent")).toContainText("Review pine");
  const calls = await prompts();
  expect(calls).toHaveLength(3);
  const original = calls[0]!.peer;
  expect(calls.filter((call) => call.peer === original).map((call) => call.text)).toEqual([
    "Revise the garden twice",
    "Main note next line",
  ]);
  expect(calls.find((call) => call.peer !== original)?.text).toMatch(
    /Side question:\nReview pine$/,
  );
});

test("a delayed /btw preserves a newer tab choice and side draft", async ({ workspace, page }) => {
  const route = await intercept(page, "delay");
  await garden(workspace, page);
  await button(page, "Side chats").click();
  await page.getByRole("menuitem", { name: /New side chat/ }).click();
  await expect(side(page)).toBeFocused();
  const selected = await side(page).getAttribute("data-thread");
  await button(page, "Close panel").click();
  await main(page).fill("/btw Check aqueduct");
  await main(page).press("Enter");
  await expect(main(page)).toHaveValue("");
  await button(page, "Side chats").click();
  await page.getByRole("menuitem", { name: "Side chat", exact: true }).click();
  await side(page).fill("South gate");
  await route.release();
  await expect(button(page, "Open side chat")).toBeVisible();
  await page.keyboard.type(" has a lamp");
  await expect(side(page)).toHaveAttribute("data-thread", selected!);
  await expect(side(page)).toHaveValue("South gate has a lamp");
});

async function holdFirstEditor(page: Page) {
  const held = Promise.withResolvers<() => void>();
  const next = Promise.withResolvers<() => void>();
  let first = true;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (first && command?.type === "watchThread" && command.threadId) {
        first = false;
        held.resolve(() => server.send(frame));
      } else if (!first && command?.type === "newSideChat") next.resolve(() => server.send(frame));
      else server.send(frame);
    });
  });
  return { held: held.promise, next: next.promise };
}

test("an older editor cannot consume the focus intended for a newer creation", async ({
  workspace,
  page,
}) => {
  const { held, next } = await holdFirstEditor(page);
  await garden(workspace, page);
  await main(page).fill("/side First question");
  await main(page).press("Enter");
  const loadFirst = await held;
  await main(page).fill("/side Second question");
  await main(page).press("Enter");
  const sendSecond = await next;
  loadFirst();
  await expect(side(page)).toBeVisible();
  await expect(main(page)).toBeFocused();
  sendSecond();
  await expect(page.getByRole("tab", { name: "Second question", selected: true })).toBeVisible();
  await expect(side(page)).toBeFocused();
});

test("typing after creation keeps focus while the side editor loads", async ({
  workspace,
  page,
}) => {
  const { held } = await holdFirstEditor(page);
  await garden(workspace, page);
  await main(page).fill("/side Review pine");
  await main(page).press("Enter");
  const release = await held;
  await main(page).fill("Main note");
  release();
  await expect(side(page)).toBeVisible();
  await expect(main(page)).toBeFocused();
  await page.keyboard.type(" next line");
  await expect(main(page)).toHaveValue("Main note next line");
  await expect(side(page)).toHaveValue("");
});

for (const mode of ["delivered", "undelivered"] as const)
  test(
    "a lost side chat reply never replays the " + mode + " command",
    async ({ workspace, page }) => {
      const route = await intercept(page, mode);
      const { prompts } = await garden(workspace, page);
      const question = "/side Read the hill";
      await main(page).fill(question);
      await main(page).press("Enter");
      await expect(page.getByRole("alert")).toContainText("Check Side chats");
      await expect(main(page)).toHaveValue(mode === "delivered" ? "" : question);
      await expect(main(page)).toBeFocused();
      await expect(side(page)).toHaveCount(0);
      await button(page, "Side chats").click();
      await expect(page.getByRole("menuitem", { name: /New side chat/ })).toBeVisible();
      const result = page.getByRole("menuitem", { name: "Read the hill" });
      if (mode === "delivered") {
        await result.click();
        await expect(page.locator(".side-view .message.agent")).toContainText("Read the hill");
        await expect.poll(async () => (await prompts()).length).toBe(2);
        expect((await prompts())[1]!.text).toMatch(/Side question:\nRead the hill$/);
      } else {
        await expect(result).toHaveCount(0);
        expect(await prompts()).toHaveLength(1);
      }
      expect(route.requests()).toBe(1);
    },
  );

test("a successful side question clears its attachment rejection", async ({ workspace, page }) => {
  const { prompts } = await garden(workspace, page);
  await main(page).fill("/side Read the hill");
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles({ name: "map.txt", mimeType: "text/plain", buffer: Buffer.from("path") });
  const remove = button(page, "Remove attachment, map.txt");
  await expect(remove).toBeVisible();
  await main(page).press("Enter");
  const error = page.getByText(/Your attachments are still here/);
  await expect(error).toBeVisible();
  await expect(main(page)).toHaveValue("/side Read the hill");
  expect(await prompts()).toHaveLength(1);
  await remove.click();
  await expect(remove).toHaveCount(0);
  await main(page).press("Enter");
  await expect(side(page)).toBeFocused();
  await expect(page.locator(".side-view .message.agent")).toContainText("Read the hill");
  await expect(error).toHaveCount(0);
  expect(await prompts()).toHaveLength(2);
});
