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
    for (const [code, group, option] of [
      ["L", "Effort", "Low"],
      ["Y", "Approvals", "Plan"],
    ] as const) {
      await message.press("Control+Shift+Key" + code);
      const current = viewer
        .getByRole("group", { name: group })
        .getByRole("button", { name: option, exact: true });
      await expect(current).toBeFocused();
      await expect(current).toHaveAttribute("aria-pressed", "true");
      await viewer.keyboard.press("Escape");
      await expect(message).toBeFocused();
      await expect(message).toHaveValue("Keep my draft");
    }
  }
  await web.keyboard.press("Control+Slash");
  const search = web.getByRole("searchbox", { name: "Search keyboard shortcuts" });
  await search.fill("Go to thread 9");
  await expect(web.getByText("Browser may use this shortcut")).toBeVisible();
  await search.fill("Keyboard shortcuts");
  await expect(web.getByText("Browser may use this shortcut")).toHaveCount(0);
});
