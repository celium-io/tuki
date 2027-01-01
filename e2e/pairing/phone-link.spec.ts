import { expect, type Browser } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPairingHost } from "../fixtures/phone-browser.ts";

// Keep one-use links in memory, out of traces and the system clipboard.
test.use({ trace: "off", screenshot: "off", video: "off" });

async function tryPairing(browser: Browser, origin: string, link: string, accepted: boolean) {
  expect(link.startsWith(origin + "/#pair=")).toBe(true);
  const phone = await browser.newPage({
    hasTouch: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    await phone.evaluate((url) => location.replace(url), link);
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    const reply = phone.waitForResponse(
      (response) => response.url() === origin + "/pair" && response.request().method() === "POST",
    );
    await button(phone, "Pair device").tap();
    expect((await reply).status()).toBe(accepted ? 204 : 401);
    if (accepted) await expect(button(phone, "Threads")).toBeVisible();
    else await expect(phone.getByRole("alert")).toBeVisible();
  } finally {
    await phone.close();
  }
}

test("a late copy cannot confirm a replacement code and only the new link pairs once", async ({
  workspace,
  browser,
}) => {
  const { desktop, origin, close } = await openPairingHost(workspace);
  try {
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Connected devices", exact: true }).click();
    const pair = button(desktop, "Pair a phone");
    const copy = button(desktop, "Copy private link");
    const clipboard = await desktop.evaluateHandle(() => {
      const links: string[] = [];
      let release: () => void;
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async writeText(link: string) {
            links.push(link);
            if (links.length === 1) await new Promise<void>((done) => (release = done));
          },
        },
      });
      return { links, finish: () => release() };
    });
    await pair.click();
    await copy.click();
    await pair.click();
    await expect(copy).toBeEnabled();
    await expect(desktop.getByRole("img", { name: "Private phone pairing code" })).toBeVisible();
    await clipboard.evaluate((c) => c.finish());
    await tryPairing(browser, origin, await clipboard.evaluate((c) => c.links[0]!), false);
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect(button(desktop, "Link copied")).toBeVisible();
    const current = await clipboard.evaluate((c) => c.links[1]!);
    await clipboard.dispose();
    await tryPairing(browser, origin, current, true);
    await tryPairing(browser, origin, current, false);
  } finally {
    await close();
  }
});

test("copy recovers from unavailable and denied clipboard access and expires with the code", async ({
  workspace,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  try {
    let errors = 0;
    desktop.on("pageerror", () => errors++);
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Connected devices", exact: true }).click();
    await desktop.clock.install();
    const pair = button(desktop, "Pair a phone");
    const copy = button(desktop, "Copy private link");
    const failure = desktop.getByText("Could not copy. Scan the code instead.");
    const success = button(desktop, "Link copied");
    const code = desktop.getByRole("img", { name: "Private phone pairing code" });
    await pair.click();
    await desktop.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    });
    await copy.click();
    await expect(failure).toBeVisible();
    expect(errors).toBe(0);
    const clipboard = await desktop.evaluateHandle(() => {
      let finish: ((ok: boolean) => void) | undefined;
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: () =>
            new Promise<void>((resolve, reject) => {
              finish = (ok) => (ok ? resolve() : reject(new Error("Denied")));
            }),
        },
      });
      return () => {
        if (!finish) throw new Error("Expected a new clipboard write");
        const pending = finish;
        finish = undefined;
        return pending;
      };
    });
    async function startCopy() {
      await desktop.getByRole("button", { name: /^(Copy private link|Link copied)$/ }).click();
      return clipboard.evaluateHandle((take) => take());
    }
    const denied = await startCopy();
    await expect(failure).toHaveCount(0);
    await denied.evaluate((finish) => finish(false));
    await expect(failure).toBeVisible();
    const retry = await startCopy();
    await retry.evaluate((finish) => finish(true));
    await expect(success).toBeVisible();
    await expect(failure).toHaveCount(0);
    const beforeRefresh = await startCopy();
    await expect(copy).toBeVisible();
    await button(desktop, "Refresh devices").click();
    await expect(code).toHaveCount(0);
    await expect(copy).toHaveCount(0);
    await pair.click();
    await expect(copy).toBeEnabled();
    await beforeRefresh.evaluate((finish) => finish(false));
    await desktop.clock.fastForward(100);
    await expect(failure).toHaveCount(0);
    const older = await startCopy();
    const newer = await startCopy();
    await newer.evaluate((finish) => finish(true));
    await expect(success).toBeVisible();
    await older.evaluate((finish) => finish(false));
    await desktop.clock.fastForward(100);
    await expect(success).toBeVisible();
    await expect(failure).toHaveCount(0);
    const expired = await startCopy();
    await desktop.clock.fastForward(300_001);
    await expect(code).toHaveCount(0);
    await expect(copy).toHaveCount(0);
    await expired.evaluate((finish) => finish(false));
    await desktop.clock.fastForward(100);
    await expect(failure).toHaveCount(0);
    await pair.click();
    await expect(copy).toBeEnabled();
    await expect(failure).toHaveCount(0);
    await expect(success).toHaveCount(0);
    expect(errors).toBe(0);
  } finally {
    await close();
  }
});
