import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";

test("session shortcuts focus the current choice without changing access or the draft", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-picker" });
  await desktop.getByRole("button", { name: /^Select model,/ }).click();
  await desktop.getByRole("option", { name: /Basic.*Claude Code/ }).click();
  await expect(desktop.getByRole("button", { name: "High", exact: true })).toBeEnabled();
  await desktop.keyboard.press("Escape");
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Keep my draft");
  for (const viewer of [desktop, web]) {
    const message = viewer.getByRole("textbox", { name: "Message", exact: true });
    await expect(message).toHaveValue("Keep my draft");
    const picker = viewer.getByRole("dialog", { name: "Select model" });
    await message.press("Control+Shift+KeyL");
    const effort = picker
      .getByRole("group", { name: "Effort" })
      .getByRole("button", { name: "Low", exact: true });
    await expect(effort).toBeFocused();
    await expect(effort).toHaveAttribute("aria-pressed", "true");
    await viewer.keyboard.press("Escape");
    await expect(message).toBeFocused();
    await expect(message).toHaveValue("Keep my draft");

    await message.press("Control+Shift+KeyY");
    const access = picker.getByRole("combobox", { name: "Access", exact: true });
    await expect(access).toBeFocused();
    await expect(access).toHaveValue("plan");
    await expect(access.getByRole("option", { name: "Plan", selected: true })).toHaveCount(1);
    await viewer.keyboard.press("Escape");
    await expect(message).toBeFocused();
    await expect(message).toHaveValue("Keep my draft");
  }
  await web.keyboard.press("Control+Slash");
  const search = web.getByRole("searchbox", { name: "Search keyboard shortcuts" });
  await search.fill("Go to thread 9");
  await expect(web.getByText("Browser may use this shortcut")).toBeVisible();
  await search.fill("Keyboard shortcuts");
  await expect(web.getByText("Browser may use this shortcut")).toHaveCount(0);
});
