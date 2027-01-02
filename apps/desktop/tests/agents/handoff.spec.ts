import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("switching agents keeps one thread and sends history only on each first turn", async ({
  desktop: { page, button, prompt, send },
}) => {
  await page.route("https://models.dev/models.json", (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { "lab/other": { id: "lab/other", name: "Other", release_date: "2026-04-02" } },
    }),
  );
  const agent = button(/^Select model,/);
  const replies = page.locator(".message.agent .prose");
  const questions = page.locator(".message.user .bubble");
  await send("approval");
  await button("Allow once").click();
  await expect(replies).toHaveText(["Permission: once"]);
  const id = await page.evaluate(() => sessionStorage.getItem("lastThread"));
  expect(id).toBeTruthy();
  await prompt().fill("Review the result");
  await agent.click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("tuki:model-releases:v1")))
    .toContain("lab/other");
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(agent).toHaveAccessibleName(/Codex/);
  await page.reload();
  await expect(agent).toHaveAccessibleName(/Codex/);
  await expect(prompt()).toHaveValue("Review the result");
  await expect(questions).toHaveText(["approval"]);
  await prompt().press("Enter");
  await expect(replies).toHaveText([
    "Permission: once",
    /approval.*Permission: once.*Review the result/s,
  ]);
  await expect(questions).toHaveText(["approval", "Review the result"]);
  await send("Second Codex turn");
  await expect(replies.nth(2)).toHaveText("Received: Second Codex turn");
  await agent.click();
  // Both adapters advertise "Other" with the same model ID. The flat list must still
  // distinguish the cached Claude Code choice from the live Codex choice.
  const options = page.getByRole("listbox");
  await expect(options.getByRole("group")).toHaveCount(0);
  await expect(options.getByRole("option")).toHaveText([
    /Demo.*Codex/,
    /Other.*Claude Code/,
    /Other.*Codex/,
    /Demo.*Claude Code/,
  ]);
  const filter = page.getByRole("group", { name: "Filter by provider" });
  await filter.getByRole("button", { name: "Claude Code" }).click();
  await expect(options.getByRole("option")).toHaveText([/Other.*Claude Code/, /Demo.*Claude Code/]);
  await expect(agent).toHaveAccessibleName("Select model, Codex, Demo");
  await filter.getByRole("button", { name: "All" }).click();
  await expect(options.getByRole("option", { name: /Other.*Codex|Codex.*Other/ })).toBeVisible();
  await options.getByRole("option", { name: /Other.*Claude Code|Claude Code.*Other/ }).click();
  await expect(agent).toHaveAccessibleName("Select model, Claude Code, Other");
  await page
    .getByRole("dialog", { name: "Select model" })
    .getByRole("button", { name: "Done" })
    .click();
  await send("Back to Claude");
  await expect(replies.nth(3)).toContainText(/Received: Second Codex turn.*Back to Claude/s);
  expect(await page.evaluate(() => sessionStorage.getItem("lastThread"))).toBe(id);
});

test("sending a handoff unchanged never reuses an earlier task as the title", async ({
  desktop: { page, prompt, send, threadAction },
}) => {
  await send("Planning notes\n\nNext task: Review the map");
  await expect(page.getByText(/^Received: Planning notes/)).toBeVisible();
  await threadAction("Continue with Codex");
  await expect(prompt()).toHaveValue(/Next task: Review the map.*Next task: $/s);
  await prompt().press("Enter");
  await expect(page.locator(".message.agent p").last()).toHaveText("Next task:");
  const path = page.getByRole("navigation", { name: "Thread path" });
  await expect(path.locator('[aria-current="page"]')).toHaveText("Continue conversation");
});

test("Codex quick start and cross-agent handoff preserve separate histories", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await send("design question\n" + "Review this line.\n".repeat(45) + "\n```text\ntrail map\n```");
  await expect(page.getByText(/^Received: design question/)).toBeVisible();
  await threadAction("Continue with Codex");
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await expect(prompt()).toHaveValue(/user:.*design question.*agent:.*Received: design question/s);
  await expect(prompt()).toBeFocused();
  expect(await prompt().evaluate((input: HTMLTextAreaElement) => input.selectionStart)).toBe(
    (await prompt().inputValue()).length,
  );
  await expect(page.locator(".message")).toHaveCount(0);
  await expect
    .poll(() =>
      prompt().evaluate(
        (input: HTMLTextAreaElement) => input.scrollHeight - input.scrollTop - input.clientHeight,
      ),
    )
    .toBeLessThan(2);
  await page.keyboard.type("independent answer");
  await prompt().press("Enter");
  const reply = page.locator(".message.agent").last();
  await expect(reply).toContainText(/Received: .*Next task: independent answer/s);
  await expect(
    reply.locator("p").filter({ hasText: "Next task: independent answer" }),
  ).toBeVisible();
  await expect(button(/^independent answer/).first()).toBeVisible();
  await page.reload();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await button(/^Open parent thread, .+/).click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Claude Code/);
  await expect(page.getByText(/^Received: design question/)).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands and threads" }).fill("New Codex thread");
  await page.getByRole("option", { name: "New Codex thread", exact: true }).click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex/);
  await expect(button(/^Open parent thread, .+/)).toHaveCount(0);
  await page.keyboard.press("Control+n");
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Claude Code/);
  await page.keyboard.press("Control+Shift+n");
  await expect(page.getByRole("textbox", { name: "Side message" })).toBeVisible();
});
