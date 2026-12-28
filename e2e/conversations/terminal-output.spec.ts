import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("terminal title and selected text stay separate from sending", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Check this");
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Check this",
  );
  await page.keyboard.press("Control+Backquote");
  const terminal = page.locator(".xterm-helper-textarea").first();
  await terminal.focus();
  await page.keyboard.type(
    `node -e "process.stdout.write(String.fromCharCode(27)+']0;Garden check'+String.fromCharCode(7));console.log('Orchid'+'Result','orchid'+'result');setTimeout(()=>{},30000)"`,
  );
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Terminal 1, Garden check", exact: true }),
  ).toHaveText("Garden check");
  await expect(page.locator(".xterm-rows")).toContainText("OrchidResult orchidresult");
  // Enter a match before ResizeObserver delivers the shorter terminal height.
  await page
    .getByRole("button", { name: "Find in terminal", exact: true })
    .evaluate(async (open: HTMLButtonElement) => {
      open.click();
      await Promise.resolve();
      const input = document.activeElement;
      if (!(input instanceof HTMLInputElement) || input.type !== "search")
        throw Error("Find lost focus");
      input.setRangeText("orchidresult");
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      // The second match has different capitalization. A fresh search would
      // silently append the first one when the terminal loses rows.
      await Promise.resolve();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  await expect(page.getByRole("searchbox", { name: "Search terminal" })).toHaveValue(
    "orchidresult",
  );
  await expect(page.locator(".xterm-selection > div").first()).toBeVisible();
  await page.locator(".xterm-screen").first().click({ button: "right" });
  const append = page.getByRole("menuitem", { name: "Add selection to message" });
  await expect(append).toBeEnabled();
  await append.click();
  await expect(draft).toHaveValue("Check this\norchidresult");
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Check this\norchidresult",
  );
  await expect(page.locator(".message.user")).toHaveCount(0);
});
