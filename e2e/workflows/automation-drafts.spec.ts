import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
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
  await button(page, "Save changes").click();
  await expect(page.locator(".schedule-summary")).toContainText("Theirs");
  await button(p, "Save changes").click();
  await expect(p.getByText(/This schedule has changed/)).toBeVisible();
  await expect(prompt).toHaveValue("Mine");
  await button(p, "Review current version").click();
  await expect(p.getByText("Theirs", { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue("Mine");
  await expect(page.locator(".schedule-summary")).toContainText("Theirs");
  await button(p, "Use my edits for the next save").click();
  await button(p, "Save changes").click();
  await expect(page.locator(".schedule-summary")).toContainText("Mine");
});
