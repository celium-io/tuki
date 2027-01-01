import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true });
test("revoking a phone replaces a failed workspace with the pairing screen", async ({
  workspace,
  page,
}) => {
  const { desktop, close } = await openPhone(workspace, page);
  try {
    // Fail the phone shell itself, outside the individual lazy views.
    await page.addInitScript(() => {
      const observe = ResizeObserver.prototype.observe;
      ResizeObserver.prototype.observe = function (target, options) {
        if (target.matches(".center.phone")) throw new Error("layout unavailable");
        observe.call(this, target, options);
      };
    });
    await page.reload();
    await expect(page.locator(".load-failure")).toContainText("Something went wrong");
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Connected devices", exact: true }).click();
    await button(desktop, "Revoke").click();
    await button(desktop, "Confirm revoke").click();
    await expect(desktop.getByText("No paired devices.")).toBeVisible();
    await expect(page.getByText("Access was revoked. Pair again to continue.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await page.getByLabel("Private pairing link").fill("incomplete");
    await expect(page.getByRole("alert")).toHaveText([
      "Use the complete link from your computer for this site.",
    ]);
    await expect(page.getByRole("status")).toHaveText(
      "Access was revoked. Pair again to continue.",
    );
    await expect(page.locator(".load-failure")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("tuki.browserExpiry"))).toBeNull();
  } finally {
    await close();
  }
});
