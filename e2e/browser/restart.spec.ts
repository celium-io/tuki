import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("an old web viewer offers recovery while a fresh link opens the restarted host", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  // A same-origin popup inherits this tab's session storage. Leave it open while
  // the fixture navigates the original tab away and stops the desktop host.
  const popup = page.waitForEvent("popup");
  await page.evaluate(() => {
    window.open(location.pathname);
  });
  const old = await popup;
  await expect(old.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await workspace.close();
  await workspace.open(peer);
  await expect(old.getByRole("alert")).toContainText("fresh link");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await old.close();
});
