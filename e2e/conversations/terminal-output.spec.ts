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
    `node -e "process.stdout.write(String.fromCharCode(27)+']0;Garden check'+String.fromCharCode(7));console.log('orchid'+'result');setTimeout(()=>{},30000)"`,
  );
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Terminal 1, Garden check", exact: true }),
  ).toHaveText("Garden check");
  await page.getByRole("button", { name: "Find in terminal", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search terminal" }).fill("orchidresult");
  await expect(page.locator(".xterm-selection > div").first()).toBeVisible();
  await page.locator(".xterm-screen").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add selection to message" }).click();
  await expect(draft).toHaveValue("Check this\norchidresult");
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Check this\norchidresult",
  );
  await expect(page.locator(".message.user")).toHaveCount(0);
});
