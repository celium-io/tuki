import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("an old web viewer keeps the unfinished comment when the link expires", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  const popup = page.waitForEvent("popup");
  await page.evaluate(() => {
    window.open(location.pathname);
  });
  const old = await popup;
  const message = old.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("publish checklist");
  await message.press("Enter");
  await expect(old.getByText("Checklist saved")).toBeVisible();
  const step = old.getByRole("button", { name: "Comment on step 2" });
  const comment = old.getByLabel("Comment", { exact: true });
  await step.click();
  await comment.fill("Discard this one");
  await comment.press("Escape");
  await old.getByRole("button", { name: "Discard changes" }).click();
  await expect(old.getByRole("button", { name: "Unsaved edits" })).toHaveCount(0);
  await step.click();
  const text = "Check first\n  and keep the spacing ";
  await comment.fill(text);
  // The local renderer connects directly to the API, whose port can change.
  // Deliver the expired session response on the old tab's next connection.
  await old.routeWebSocket("**/client", (socket) =>
    socket.close({ code: 4401, reason: "Unauthorized" }),
  );
  await workspace.close();
  await workspace.open(peer);
  await expect(old.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await expect(old.getByRole("alert")).toContainText("fresh link");
  await expect(page.getByRole("button", { name: "Unsaved edits" })).toHaveCount(0);
  await old.getByRole("button", { name: "Unsaved edits" }).click();
  const copy = old.getByRole("dialog").getByRole("textbox");
  await expect(copy).toHaveAccessibleName(/Unfinished comment.*source unavailable.*Plan step 2/);
  await expect(copy).toHaveValue(text);
  const canLeave = () =>
    old.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await canLeave()).toBe(false);
  await old.getByRole("button", { name: "Discard local copy" }).click();
  await old.getByRole("button", { name: "Discard changes" }).click();
  expect(await canLeave()).toBe(true);
  await old.close();
});

test("an old web viewer offers recovery while a fresh link opens the restarted host", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  // Keep the last composer edit unacknowledged even on a slow shutdown.
  await page.context().routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const action = JSON.parse(String(message)).command?.action;
      if (action?.type !== "setDraft" || action.draft !== "Keep these notes") server.send(message);
    });
  });
  // A same-origin popup inherits this tab's session storage. Leave it open while
  // the fixture navigates the original tab away and stops the desktop host.
  const popup = page.waitForEvent("popup");
  await page.evaluate(() => {
    window.open(location.pathname);
  });
  const old = await popup;
  await expect(old.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  const message = old.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("A separate thread");
  await message.press("Enter");
  await expect(old.getByText("Received: A separate thread", { exact: true })).toBeVisible();
  await message.fill("publish checklist");
  await message.press("Enter");
  await old.getByRole("button", { name: "Comment on step 2" }).click();
  await old.getByLabel("Comment", { exact: true }).fill("Check the map first.");
  await old.getByRole("button", { name: "Add comment" }).click();
  await expect(old.getByText("Checklist saved")).toBeVisible();
  await old
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await old
    .locator(".thread-name")
    .filter({ hasText: "A separate thread" })
    .click({ modifiers: ["ControlOrMeta"] });
  await old.getByRole("textbox", { name: "Side message" }).fill("Other notes");
  await message.fill("Keep these notes");
  // The local renderer connects directly to the API, whose port can change.
  // Deliver the expired session response on the old tab's next connection.
  await old.routeWebSocket("**/client", (socket) =>
    socket.close({ code: 4401, reason: "Unauthorized" }),
  );
  await workspace.close();
  await workspace.open(peer);
  await expect(old.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await expect(old.getByRole("alert")).toContainText("fresh link");
  await expect(message).toHaveValue("Keep these notes");
  await expect(message).not.toBeEditable();
  const side = old.getByRole("textbox", { name: "A separate thread" });
  await expect(side).toHaveValue("Other notes");
  await expect(side).not.toBeEditable();
  await expect(old.getByRole("button", { name: "Send", exact: true })).not.toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Unsaved edits" })).toHaveCount(0);
  await old.getByRole("button", { name: "Unsaved edits" }).click();
  await expect(old.getByRole("dialog").getByRole("textbox")).toHaveValue(/Check the map first/);
  await old.getByRole("button", { name: "Discard local copy" }).click();
  await old.getByRole("button", { name: "Discard changes" }).click();
  await expect(message).toHaveValue("Keep these notes");
  await expect(side).toHaveValue("Other notes");
  expect(
    await old.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
  ).toBe(false);
  await old.close();
});
