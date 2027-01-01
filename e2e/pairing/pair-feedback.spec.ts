import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, copyPairingLink, openPairingHost } from "../fixtures/phone-browser.ts";

test.use({
  ignoreHTTPSErrors: true,
  trace: "off",
  hasTouch: true,
  viewport: { width: 390, height: 844 },
});

test("a corrected link clears the rejected attempt and pairs only on request", async ({
  workspace,
  page,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  try {
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Connected devices", exact: true }).click();
    await button(desktop, "Pair a phone").click();
    await page.goto(await copyPairingLink(desktop));
    await button(desktop, "Pair a phone").click();
    const fresh = await copyPairingLink(desktop);
    const pair = button(page, "Pair device");
    const input = page.getByLabel("Private pairing link");
    const alert = page.getByRole("alert");
    await pair.tap();
    await expect(alert).toHaveText("Use a fresh pairing link from your Tuki host.");
    await page.setViewportSize({ width: 320, height: 740 });
    await input.fill("incomplete");
    await expect(alert).toHaveText(["Use the complete link from your computer for this site."]);
    await expect(pair).toBeDisabled();
    await input.fill(fresh);
    await expect(pair).toBeEnabled();
    await expect(alert).toHaveCount(0);
    await pair.tap();
    await expect(button(page, "Threads")).toBeVisible();

    // Reopening the invitation with the same cookie must offer reconnection.
    await page.goto("about:blank");
    await page.goto(fresh);
    await pair.tap();
    await expect(alert).toContainText("This browser is already paired.");
    await button(page, "Try reconnecting").tap();
    await expect(button(page, "Threads")).toBeVisible();
  } finally {
    await close();
  }
});

test("a temporary pairing failure allows explicit retry with the same invitation", async ({
  workspace,
  page,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  try {
    const message = { name: "Message", exact: true };
    await desktop.getByRole("textbox", message).fill("Garden plan");
    await expect(page.getByRole("textbox", message)).toHaveValue("Garden plan");
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Connected devices", exact: true }).click();
    await button(desktop, "Pair a phone").click();
    await page.goto(await copyPairingLink(desktop));
    await page.getByLabel("Device name").fill("Garden phone");
    const pair = button(page, "Pair device");
    const alert = page.getByRole("alert");
    let requests = 0;
    await page.route("**/pair", async (route) => {
      const request = route.request();
      expect(request.method()).toBe("POST");
      requests++;
      if (requests === 1) return route.fulfill({ status: 503, body: "Private proxy diagnostic" });
      if (requests === 2) return route.abort("internetdisconnected");
      if (requests === 3)
        return route.continue({
          postData: JSON.stringify({ ...request.postDataJSON(), version: 0 }),
        });
      if (requests === 4) return route.fulfill({ status: 403, body: "Private host diagnostic" });
      return route.continue();
    });
    await pair.tap();
    await expect(alert).toHaveText("Pairing is temporarily unavailable. Try again in a moment.");
    await expect(pair).toBeEnabled();
    expect(requests).toBe(1);
    await pair.tap();
    await expect(alert).toHaveText(
      "Cannot reach Tuki. Check your private network and that the host is running.",
    );
    expect(requests).toBe(2);
    await pair.tap();
    await expect(alert).toHaveText("Update Tuki on your phone and computer before connecting.");
    expect(requests).toBe(3);
    await pair.tap();
    await expect(alert).toHaveText("Could not pair. Check Phone access on your computer.");
    expect(requests).toBe(4);
    await pair.tap();
    await expect(page.getByRole("textbox", message)).toHaveValue("Garden plan");
    expect(requests).toBe(5);
    await button(desktop, "Refresh devices").click();
    await expect(desktop.getByText("Garden phone", { exact: true })).toBeVisible();
  } finally {
    await close();
  }
});
