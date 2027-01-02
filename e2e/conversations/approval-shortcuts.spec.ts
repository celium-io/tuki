import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const card = (page: Page) => page.getByRole("group", { name: "Approval required" });
const focusRequest = "Control+Shift+Comma";

async function ask(page: Page, text = "approval choices") {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(card(page)).toBeVisible();
}

test("approval shortcuts focus before sending the exact provider choice", async ({
  workspace,
  page,
}, info) => {
  const desktop = await workspace.open("agent.ts");
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page);
  const request = card(page);
  for (const width of [1280, 320, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(request).toBeInViewport();
    await request.screenshot({ path: info.outputPath(`approval-${width}.png`) });
    expect(await request.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await prompt(page).pressSequentially("cadnA");
  await expect(prompt(page)).toHaveValue("cadnA");
  await page.keyboard.press(focusRequest);
  await expect(request).toBeFocused();
  for (const [key, label, hint] of [
    ["c", "Cancel request", "C"],
    ["a", "Yes", "A"],
    ["Shift+a", "Yes, and don't ask again for similar commands", "Shift+A"],
    ["d", "No", "D"],
  ] as const) {
    await page.keyboard.press(key);
    const button = request.getByRole("button", { name: label, exact: true });
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute("aria-keyshortcuts", hint);
    await expect(button.locator("kbd")).toBeVisible();
    await expect(button.locator("kbd")).toHaveText(hint === "Shift+A" ? /^(Shift\+|⇧)A$/ : hint);
  }
  await expect(request.getByRole("button", { name: "Deny with a note" }).locator("kbd")).toHaveText(
    "N",
  );
  await expect(prompt(page)).toHaveValue("cadnA");
  await expect(card(desktop)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(desktop.getByText("Permission: refuse", { exact: true })).toBeVisible();
  for (const [key, activation, answer] of [
    ["c", "Enter", "Permission cancelled"],
    ["a", "Space", "Permission: confirm"],
    ["Shift+a", "Enter", "Permission: remember"],
  ] as const) {
    await expect(request).toHaveCount(0);
    await ask(page);
    await page.keyboard.press(focusRequest);
    await page.keyboard.press(key);
    await expect(card(desktop)).toBeVisible();
    await page.keyboard.press(activation);
    await expect(desktop.getByText(answer, { exact: true })).toBeVisible();
  }
});

test("keyboard review stays with the focused chat and never carries to the next request", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("agent.ts", {
    TUKI_TEST_SIDE_TRACE: join(workspace.dir, "approval.jsonl"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await ask(page);
  await page.keyboard.press("Control+Shift+n");
  const side = page.getByRole("textbox", { name: "Side message" });
  await side.fill("approval");
  await side.press("Enter");
  const sideCard = page.locator(".side-view").getByRole("group", { name: "Approval required" });
  await expect(sideCard).toBeVisible();
  await side.press(focusRequest);
  await expect(sideCard).toBeFocused();
  await page.keyboard.press("Shift+a");
  await expect(sideCard).toBeFocused();
  await page.keyboard.press("a");
  await expect(sideCard.getByRole("button", { name: "Allow once" })).toBeFocused();
  await page.keyboard.press("Shift+a");
  await expect(sideCard).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sideCard).toBeVisible();
  await prompt(page).press(focusRequest);
  await page.keyboard.press("Shift+a");
  const remember = page.getByRole("button", { name: /Yes, and don't ask/ });
  await expect(remember).toBeFocused();
  await remember.dispatchEvent("keydown", { key: "d", code: "KeyD", isComposing: true });
  await remember.dispatchEvent("keydown", { key: "n", code: "KeyN", repeat: true });
  await expect(remember).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect(remember).toBeFocused();
  expect(
    await remember.evaluate((el) =>
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ),
  ).toBe(false);
  await prompt(desktop).press(focusRequest);
  await desktop.keyboard.press("d");
  await desktop.keyboard.press("Enter");
  await expect(remember).toHaveCount(0);
  await expect(page.getByText("Permission: refuse", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(sideCard).toBeVisible();
  await side.press(focusRequest);
  await page.keyboard.press("d");
  await page.keyboard.press("Space");
  await expect(
    page.locator(".side-view").getByText("Permission: deny", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Permission: remember", { exact: true })).toHaveCount(0);
});

test("an unavailable or partial shortcut disarms the previously focused grant", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("agent.ts");
  await page.keyboard.press("Control+Slash");
  await page.getByRole("button", { name: /Change Focus approval request/ }).click();
  await page.getByLabel("Record shortcut").press("Control+Shift+Digit8");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.reload();
  await ask(page, "approval scopes");
  await prompt(page).press(focusRequest);
  await expect(prompt(page)).toBeFocused();
  await expect(card(page).locator(".approval-focus-key")).toContainText(/^(Ctrl\+Shift\+|⇧⌘)8$/);
  await prompt(page).press("Control+Shift+Digit8");
  await expect(card(page)).toBeFocused();
  for (const key of ["a", "1"]) {
    await page.keyboard.press("Shift+a");
    await expect(card(page).getByRole("button", { name: "Always allow" })).toBeFocused();
    await page.keyboard.press(key);
    await expect(card(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card(desktop)).toBeVisible();
  }
  await page.keyboard.press("1");
  await page.keyboard.press("0");
  const tenth = card(page).getByRole("button", { name: "Scope 10", exact: true });
  await expect(tenth).toBeFocused();
  await expect(tenth.locator("kbd")).toHaveText("10");
  await page.keyboard.press("Enter");
  await expect(desktop.getByText("Permission: scope-10", { exact: true })).toBeVisible();
  await expect(desktop.getByText("Permission: remember", { exact: true })).toHaveCount(0);
});
