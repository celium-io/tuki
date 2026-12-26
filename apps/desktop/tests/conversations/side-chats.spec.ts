import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("side chats keep the main composer, switch tabs, restore and promote", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("Main topic");
  const main = page.locator(".center");
  const right = page.locator(".side-view");
  const input = page.getByRole("textbox", { name: "Side message" });
  await expect(main.getByText("Received: Main topic")).toBeVisible();
  await prompt().fill("Keep my draft");
  const selectReply = () =>
    main
      .locator(".message.agent p")
      .first()
      .evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      });
  await selectReply();
  await button("Quote").click();
  await expect(prompt()).toHaveValue("Keep my draft\n\n> Received: Main topic\n\n");
  await prompt().fill("Keep my draft");
  await selectReply();
  await button("Ask in side chat").click();
  await expect(input).toHaveValue("> Received: Main topic\n\n");
  await expect(prompt()).toHaveValue("Keep my draft");
  await expect(button("Add to chat")).toBeDisabled();
  await input.fill("First question");
  await input.press("Enter");
  await expect(right.locator(".message.agent")).toContainText("user: Main topic");
  await expect(main).not.toContainText("First question");
  await button("Add to chat").click();
  await expect(prompt()).toHaveValue(/^Keep my draft\n\nFrom First question/);
  await button("Add tab").click();
  await page.getByRole("menuitem", { name: "New side chat" }).click();
  await expect(page.getByRole("tab", { name: "Side chat", selected: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(right.getByText(/Started from Main topic/)).toBeVisible();
  await expect(right.getByRole("heading", { name: "Side chat" })).toHaveCount(0);
  const bounds = await right.boundingBox();
  expect((await input.boundingBox())!.y).toBeGreaterThan(bounds!.y + bounds!.height / 2);
  await input.fill("Second draft");
  await page.getByRole("tab", { name: "First question" }).click();
  await expect(right.locator(".message.agent")).toContainText("First question");
  await button("Files").click();
  await page.getByRole("tab", { name: "Side chat" }).click();
  await expect(input).toHaveValue("Second draft");
  await page.reload();
  await expect(input).toHaveValue("Second draft");
  await expect(prompt()).toHaveValue(/^Keep my draft/);
  await button("Close Side chat tab").click();
  await button("Close panel").click();
  await button("Side chats").click();
  await page.getByRole("menuitem", { name: "First question" }).click();
  await expect(right.locator(".message.agent")).toContainText("First question");
  await button("Open in main view").click();
  await expect(main.locator(".message.agent")).toContainText("First question");
  await button(/^Open parent thread, .+/).click();
  await expect(prompt()).toHaveValue(/^Keep my draft/);
  await send("/btw Another question");
  await expect(right.locator(".message.agent")).toContainText("Another question");
  await expect(prompt()).toHaveValue("");
  await expect(main.locator(".message.user")).toHaveCount(1);
  await prompt().pressSequentially("@");
  await page.getByRole("option", { name: "First question" }).click();
  await expect(prompt()).toHaveValue(/^From First question/);
  await button("Close panel").click();
  await button("New thread in workspace").click();
  await expect(main.locator(".crumb strong")).toHaveText("New thread");
  await page
    .getByRole("navigation", { name: "Projects" })
    .getByText("Main topic", { exact: true })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(input).toHaveValue(/^From First question/);
  await expect(prompt()).toHaveValue("");
  await expect(button("Add to chat")).toHaveCount(0);
});
