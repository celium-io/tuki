import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { runCommand } from "../fixtures/desktop-window.ts";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const field = (p: Page, name: string) => p.getByRole("textbox", { name, exact: true });
async function enable(p: Page) {
  await button(p, "Settings").click();
  await p.getByRole("button", { name: "Lab", exact: true }).click();
  for (const name of ["Workflows", "Scheduled tasks"]) {
    const toggle = p.getByRole("switch", { name, exact: true });
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await p.keyboard.press("Escape");
}

test("task form at desktop and narrow widths", async ({ workspace }) => {
  const p = await workspace.open(peer);
  await enable(p);
  await button(p, "Scheduled tasks").click();
  await button(p, "New task").click();
  await expect(field(p, "Task name")).toBeVisible();
  await p.getByText("At an interval", { exact: true }).click();
  for (const width of [1280, 390, 640]) {
    await p.setViewportSize({ width, height: 880 });
    await expect(button(p, "Create task")).toBeAttached();
    await expect(
      p.locator(".schedule-form").evaluate((form) => form.scrollWidth <= form.clientWidth),
    ).resolves.toBe(true);
  }
});

test("thread menu creates a one-time reminder and a bounded repeating task in the same thread", async ({
  workspace,
}) => {
  const p = await workspace.open(peer);
  const message = field(p, "Message");
  await message.fill("Review the route");
  await message.press("Enter");
  await expect(p.getByText("Received: Review the route")).toBeVisible();
  await button(p, "Thread menu").click();
  await expect(p.getByRole("menuitem", { name: /Remind me|Schedule in this thread/ })).toHaveCount(
    0,
  );
  await p.keyboard.press("Escape");
  await enable(p);
  await button(p, "Thread menu").click();
  await expect(
    p.getByRole("menuitem", { name: "Schedule in this thread", exact: true }),
  ).toBeEnabled();
  await p.getByRole("menuitem", { name: "Remind me", exact: true }).click();
  await expect(p.getByLabel("Run at")).toBeVisible();
  await expect(
    p.getByRole("combobox", { name: "Conversation" }).locator("option:checked"),
  ).toContainText("Continue this thread");
  await field(p, "Prompt").fill("Follow up on the route");
  await button(p, "Create task").click();
  await expect(p.locator(".schedule-summary")).toContainText("Follow up on the route");
  const row = p.locator(".thread-name").filter({ hasText: "Review the route" });
  await row.click({ button: "right" });
  await expect(p.getByRole("menuitem", { name: "Remind me", exact: true })).toBeEnabled();
  await p.getByRole("menuitem", { name: "Schedule in this thread", exact: true }).click();
  await field(p, "Task name").fill("Route audit");
  await field(p, "Prompt").fill("Check the route");
  await p.getByText("At an interval", { exact: true }).click();
  await p.getByLabel("Every (minutes)").fill("5");
  await p.getByText("When to stop").click();
  await p.getByLabel("After this many runs").fill("2");
  await button(p, "Create task").click();
  const audit = p.locator(".schedule-row").filter({ hasText: "Route audit" });
  await expect(audit).toContainText("Every 5 minutes");
  await audit.getByRole("button", { name: "Run now" }).click();
  await expect(audit).toContainText("1 of 2 runs");
  await row.click();
  await expect(p.getByText("Received: Check the route")).toBeVisible();
  await expect(p.getByText("Received: Review the route")).toBeVisible();
  await runCommand(p, "Remind me");
  await expect(p.getByLabel("Run at")).toBeVisible();
  await expect(
    p.getByRole("combobox", { name: "Conversation" }).locator("option:checked"),
  ).toContainText("Review the route");
});

test("a first approval allows a reminder without overwriting an unfinished task", async ({
  workspace,
}) => {
  const p = await workspace.open(peer);
  await enable(p);
  const message = field(p, "Message");
  await message.fill("approval");
  await message.press("Enter");
  await expect(p.locator(".approval").first()).toBeVisible();
  await button(p, "Scheduled tasks").click();
  await button(p, "New task").click();
  await field(p, "Task name").fill("Original draft");
  await button(p, "Back to chat").click();
  const remind = async () => {
    await button(p, "Thread menu").click();
    const menu = p.getByRole("menu");
    await expect(menu).toContainText("Answer before you settle, snooze, archive or delete.");
    await expect(menu.getByRole("menuitem", { name: "Archive", exact: true })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "Remind me", exact: true }).click();
  };
  await remind();
  await expect(p.getByText(/You have an unfinished task/)).toBeVisible();
  await expect(field(p, "Task name")).toHaveValue("Original draft");
  await button(p, "Cancel").click();
  await button(p, "Discard changes").click();
  await button(p, "Back to chat").click();
  await remind();
  await field(p, "Prompt").fill("Check again");
  await button(p, "Create task").click();
  await expect(p.locator(".schedule-summary")).toContainText("Check again");
  await button(p, "Back to chat").click();
  await expect(p.locator(".approval").first()).toBeVisible();
  await button(p, "Allow once").click();
  await expect(p.getByText("Permission: once")).toBeVisible();
});

for (const [area, other, create, name] of [
  ["Workflows", "Scheduled tasks", "New workflow", "Workflow name"],
  ["Scheduled tasks", "Workflows", "New task", "Task name"],
] as const) {
  test(area + " protects Escape and resumes after navigation", async ({ workspace }) => {
    const p = await workspace.open(peer);
    await enable(p);
    const click = (n: string) => button(p, n).click();
    await click(area);
    await click(create);
    await field(p, name).fill("Route check");
    await p.keyboard.press("Escape");
    await click("Keep editing");
    await expect(field(p, name)).toHaveValue("Route check");
    if (area === "Workflows") {
      await click("JSON");
      await field(p, "Template JSON").fill("{unfinished");
    }
    await click(other);
    await click(area);
    await expect(area === "Workflows" ? field(p, "Template JSON") : field(p, name)).toHaveValue(
      area === "Workflows" ? "{unfinished" : "Route check",
    );
    await click("Cancel");
    await click("Discard changes");
    await click(create);
    await expect(field(p, name)).not.toHaveValue("Route check");
    await field(p, name).press("Escape");
    await expect(button(p, create)).toBeVisible();
  });
}

test("a run preserves an edit while a second edit needs review", async ({ workspace, page }) => {
  const p = await workspace.open(peer);
  await enable(p);
  for (const viewer of [p, page]) await button(viewer, "Scheduled tasks").click();
  await button(p, "New task").click();
  await field(p, "Task name").fill("Check map");
  const prompt = field(p, "Prompt");
  await prompt.fill("Original");
  await button(p, "Create task").click();
  await button(p, "Edit").click();
  await prompt.fill("During run");
  await button(page, "Run now").click();
  await expect(page.locator(".schedule-state")).toContainText("Last run");
  await button(p, "Save changes").click();
  await expect(page.locator(".schedule-summary")).toContainText("During run");
  for (const viewer of [p, page]) await button(viewer, "Edit").click();
  await prompt.fill("Mine");
  await field(page, "Prompt").fill("Theirs");
  await page.getByText("When to stop").click();
  await page.getByLabel("After this many runs").fill("2");
  await page.getByLabel("End date and time").fill("2099-01-01T09:00");
  await page.getByLabel("Stop when the agent reports the task is done").check();
  await button(page, "Save changes").click();
  await expect(page.locator(".schedule-summary")).toContainText("Theirs");
  await button(p, "Save changes").click();
  await expect(p.getByText(/This schedule has changed/)).toBeVisible();
  await expect(prompt).toHaveValue("Mine");
  await button(p, "Review current version").click();
  await expect(p.getByText("Theirs", { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue("Mine");
  await expect(page.locator(".schedule-summary")).toContainText("Theirs");
  await expect(p.getByText(/Run limit: 2 .*Ends .*2099.*Stop on agent completion/)).toBeVisible();
  await button(p, "Use my edits for the next save").click();
  await button(p, "Save changes").click();
  await expect(page.locator(".schedule-summary")).toContainText("Mine");
  await button(page, "Edit").click();
  await expect(page.getByLabel("After this many runs")).toHaveValue("2");
  await expect(page.getByLabel("End date and time")).toHaveValue("2099-01-01T09:00");
  await expect(page.getByLabel("Stop when the agent reports the task is done")).toBeChecked();
});
