import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("fresh Claude and Codex threads prepare before typing and can still switch agents", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await page.keyboard.press("Control+n");
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await expect(page.locator(".message")).toHaveCount(0);
  await prompt().fill("draft only");
  await button(/^Select model,/).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt()).toHaveValue("draft only");
  await threadAction("Session setup");
  await page.getByLabel("Additional instructions").fill("After warmup");
  await button("Save session setup").click();
  await send("setup");
  await expect(page.getByText("Instructions append After warmup")).toBeVisible();
  await expect(page.locator(".message.user")).toHaveCount(1);
  await expect(page.getByText("Received: draft only")).toHaveCount(0);
});

test("Claude prepares on first input without sending a draft", async ({
  desktop: { page, button, prompt, send },
}) => {
  await prompt().fill("unsent");
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await expect(page.locator(".message")).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("unsent");
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await send("edited");
  await expect(page.getByText("Received: edited")).toBeVisible();
  await expect(page.locator(".message.user")).toHaveCount(1);
});

test("Codex keeps its prepared session across a viewer reload", async ({
  desktop: { page, button, prompt },
}) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands and threads" }).fill("New Codex thread");
  await page.getByRole("option", { name: "New Codex thread", exact: true }).click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await prompt().fill("draft only");
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await expect(page.locator(".message")).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("draft only");
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
  await prompt().press("Enter");
  await expect(page.getByText("Received: draft only")).toBeVisible();
  await expect(page.getByText("Original answer")).toHaveCount(0);
  await expect(page.locator(".message.user")).toHaveCount(1);
});

test("Codex restores the first prompt after losing an empty session without auto-sending", async ({
  desktop: { page, button, prompt, send },
}) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands and threads" }).fill("New Codex thread");
  await page.getByRole("option", { name: "New Codex thread", exact: true }).click();
  // Thread selection round-trips through the server. Wait for the new composer.
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await send("lose empty session");
  await expect(page.getByText(/back in the composer/)).toBeVisible();
  await expect(prompt()).toHaveValue("lose empty session");
  await expect(page.locator(".message.user")).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("lose empty session");
  await send("new attempt");
  await expect(page.getByText("Received: new attempt")).toBeVisible();
  await expect(page.getByText("Original answer")).toHaveCount(0);
  await send("lose empty session");
  await expect(page.getByText(/was lost when the Codex/)).toBeVisible();
  await expect(prompt()).toHaveValue("");
  await expect(page.getByText("Received: new attempt")).toBeVisible();
});
