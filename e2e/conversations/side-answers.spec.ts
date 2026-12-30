import { expect, type Page } from "@playwright/test";
import { button, openPhone } from "../fixtures/phone-browser.ts";
import { test } from "../fixtures/scripted-workspace.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const side = (page: Page) => page.locator(".side-view");
const last = (page: Page) => side(page).locator(".message.agent").last();

test("returning a side answer requires the displayed answer and parent draft", async ({
  workspace,
  page: web,
  browser,
}) => {
  const held: (() => void)[] = [];
  let paused = false;
  let pending: number | undefined;
  let replies = 0;
  await web.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.action?.type === "returnToParent") pending = id;
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (pending !== undefined && JSON.parse(String(frame)).id === pending) {
        pending = undefined;
        replies++;
      }
      if (paused) held.push(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  await web.setViewportSize({ width: 1440, height: 900 });
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    hasTouch: true,
    viewport: { width: 390, height: 780 },
  });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    const viewers = [desktop, phone, web];
    const shared = async (draft: string) => {
      for (const page of viewers) await expect(message(page)).toHaveValue(draft);
    };
    const ask = async (page: Page, plan: string) => {
      const input = page.getByRole("textbox", { name: "Side message" });
      await input.fill(plan);
      await input.press("Enter");
      await expect(last(page)).toContainText("Received: " + plan);
      await expect(button(page, "Add to chat")).toBeEnabled();
    };
    await message(web).fill("Route plan");
    await message(web).press("Enter");
    await expect(web.getByText("Received: Route plan")).toBeVisible();
    await message(web).fill("/side Route options");
    await message(web).press("Enter");
    const add = button(web, "Add to chat");
    await expect(add).toBeEnabled();
    await button(desktop, "Side chats").click();
    await desktop.getByRole("menuitem", { name: /Route options/ }).click();
    await message(web).fill("Parent scratch");
    await shared("Parent scratch");
    await ask(web, "Plan A via Lake");
    await expect(last(desktop)).toContainText("Plan A via Lake");
    const suggestion = web.getByRole("option", { name: /Route options.*Append last answer/ });
    for (const conflict of ["answer", "draft", "mention"]) {
      const draft =
        conflict === "answer" ? "Parent scratch" : conflict === "draft" ? "Check crossings" : "@";
      const expected = conflict === "draft" ? "Packing list for a different trip" : draft;
      if (conflict !== "answer") await message(web).fill(draft);
      await shared(draft);
      const control = conflict === "mention" ? suggestion : add;
      await expect(control).toBeEnabled();
      paused = true;
      if (conflict === "draft") {
        await message(phone).tap();
        await message(phone).fill(expected);
        await expect(message(desktop)).toHaveValue(expected);
      } else {
        await ask(desktop, conflict === "answer" ? "Plan B via Summit" : "Plan C via Forest");
      }
      await expect(last(web)).toContainText(
        conflict === "answer" ? "Plan A via Lake" : "Plan B via Summit",
      );
      await expect(message(web)).toHaveValue(draft);
      const before = replies;
      await control.click();
      await expect.poll(() => replies).toBe(before + 1);
      paused = false;
      for (const deliver of held.splice(0)) deliver();
      await shared(expected);
      await expect(
        web.getByText(
          conflict === "draft"
            ? /Review the main draft and try again/
            : /Review the latest answer and try again/,
        ),
      ).toBeVisible();
      await web.reload();
      await shared(expected);
      await expect(add).toBeEnabled();
      await expect(web.locator(".center .message.user")).toHaveCount(1);
    }
    await web.setViewportSize({ width: 1190, height: 780 });
    await message(web).fill("Next @");
    await suggestion.click();
    await shared("Next \n\nFrom Route options\nReceived: Plan C via Forest");
    await message(web).fill("Parent scratch");
    await shared("Parent scratch");
    await add.click();
    await shared("Parent scratch\n\nFrom Route options\nReceived: Plan C via Forest");
    await expect(web.locator(".center .message.user")).toHaveCount(1);

    await button(web, "Open in main view").click();
    await expect(web.locator(".center .message.agent").last()).toContainText("Plan C via Forest");
    await button(web, "Thread menu").click();
    const copy = web.getByRole("menuitem", { name: "Copy last answer to parent draft" });
    await expect(copy).toBeEnabled();
    paused = true;
    await message(phone).fill("Fresh notes");
    await expect(message(desktop)).toHaveValue("Fresh notes");
    const before = replies;
    await copy.click();
    await expect.poll(() => replies).toBe(before + 1);
    paused = false;
    for (const deliver of held.splice(0)) deliver();
    await expect(web.getByText(/Review the main draft and try again/)).toBeVisible();
    await expect(web.locator(".center .message.agent").last()).toContainText("Plan C via Forest");
    await expect(message(desktop)).toHaveValue("Fresh notes");
    await web.getByRole("button", { name: /Open parent thread,/ }).click();
    await shared("Fresh notes");
  } finally {
    await phone.close();
    await close();
  }
});
