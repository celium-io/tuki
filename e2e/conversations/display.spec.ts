import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true });

test("command, patch and plan approvals retain the action and the result", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("display.ts");
  await web.setViewportSize({ width: 390, height: 750 });
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review changes");
  await input.press("Enter");
  for (const viewer of [desktop, web]) {
    const card = viewer.getByRole("group", { name: "Approval required" });
    await expect(card.getByText("echo Hello", { exact: true })).toBeVisible();
  }
  await desktop.getByRole("button", { name: "Allow once" }).click();
  for (const viewer of [desktop, web]) {
    const card = viewer.getByRole("group", { name: "Approval required" });
    await expect(card.getByRole("region", { name: "Proposed changes" })).toContainText("+new");
    await expect(card.getByRole("button", { name: "Allow once" })).toBeInViewport({ ratio: 1 });
    await expect(viewer.getByText("echo Hello", { exact: true })).toHaveCount(1);
    await expect(viewer.locator(".tool-row")).toHaveCount(1);
    await expect(viewer.getByRole("img", { name: "Exit code 0 · Tool in progress" })).toBeVisible();
    await expect(viewer.getByText("Run check", { exact: true })).toHaveCount(0);
  }
  for (const viewport of [
    { width: 320, height: 800 },
    { width: 568, height: 320 },
  ]) {
    await web.setViewportSize(viewport);
    const card = web.getByRole("group", { name: "Approval required" });
    for (const name of [
      "Cancel request",
      "Allow once",
      "Always allow changes in this project",
      "Deny",
    ])
      await expect(card.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
  }
  await web.setViewportSize({ width: 390, height: 750 });
  await web.getByRole("button", { name: "Allow once" }).click();
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByRole("heading", { name: "Next steps" })).toBeVisible();
    await viewer.getByText("echo Hello", { exact: true }).click();
    await expect(viewer.getByText("Exit code 0 · Tool failed", { exact: true })).toBeVisible();
    await expect(viewer.getByText("Hello", { exact: true })).toBeVisible();
    await expect(viewer.getByText("Terminal term")).toHaveCount(0);
    await viewer.getByText("Update guide", { exact: true }).click();
    await expect(viewer.getByRole("region", { name: "Changes", exact: true })).toContainText(
      "-old",
    );
  }
  await desktop.getByRole("button", { name: "No, keep planning" }).click();
  for (const viewer of [desktop, web])
    await expect(viewer.getByText("Stopped", { exact: true })).toBeVisible();
});
