import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";

test("discard from the palette preserves newer typing in another window", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("agent.ts");
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  const other = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Map the park");
  await prompt.press("Enter");
  await expect(page.getByText("Received: Map the park")).toBeVisible();
  await desktop.keyboard.press("Control+Shift+n");
  await expect(desktop.getByRole("textbox", { name: "Side message" })).toBeVisible();
  await prompt.fill("Keep the draft");
  await expect(other).toHaveValue("Keep the draft");
  const undo = desktop.locator(".thread-undo").getByRole("button", { name: "Undo", exact: true });
  async function discard() {
    await desktop.keyboard.press("Control+k");
    await desktop.getByRole("combobox", { name: "Commands and threads" }).fill("Discard draft");
    await desktop.getByRole("option", { name: "Discard draft", exact: true }).click();
    const dialog = desktop.getByRole("dialog", { name: "Discard draft?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Discard draft" }).click();
    await expect(other).toHaveValue("");
    await expect(undo).toBeVisible();
  }
  await discard();
  await undo.click();
  await expect(other).toHaveValue("Keep the draft");
  await expect(prompt).toHaveValue("Keep the draft");
  await discard();
  await other.fill("A newer edit");
  await expect(prompt).toHaveValue("A newer edit");
  await undo.click();
  await expect(desktop.locator(".error-strip")).toContainText(/can't undo.*changed/i);
  await expect(other).toHaveValue("A newer edit");
  await expect(prompt).toHaveValue("A newer edit");
});
