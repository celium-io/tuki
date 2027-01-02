import assert from "node:assert/strict";
import type { Browser, Locator } from "@playwright/test";
import {
  checkDeviceLinks,
  checkWorkspace,
  reportFailure,
  runPreview,
} from "../../../.github/quality/site-preview.ts";

async function checkWebsite(browser: Browser, origin: string) {
  const page = await browser.newPage();
  for (const width of [320, 390, 639, 640, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal((await page.goto(origin))?.status(), 200);
    assert.equal(
      await page.getByRole("link", { name: "Docs", exact: true }).getAttribute("href"),
      "https://docs.tuki.run",
    );
    const preview = page.getByRole("link", { name: "Get the preview" }).first();
    assert.ok(await preview.isVisible(), "Show the preview link");
    assert.equal(await preview.getAttribute("href"), "https://docs.tuki.run/nightly");
    const home = page.getByRole("link", { name: "Tuki home" });
    const [bird, wordmark] = await home.locator("svg path").evaluateAll((paths) =>
      paths.map((path) => {
        const { left, right, width } = path.getBoundingClientRect();
        return { left, right, width };
      }),
    );
    assert.ok(
      bird && wordmark && bird.width >= 24 && bird.right < wordmark.left && wordmark.width >= 48,
      "Keep the kingfisher visible beside the Tuki wordmark",
    );
    // The fallback font can be wider. The last link once wrapped below the logo on Linux.
    for (const spacing of ["normal", "0.05em"]) {
      const header = page.locator("header");
      await header.evaluate((node, value) => (node.style.letterSpacing = value), spacing);
      const last = await header.getByRole("link", { name: "GitHub" }).boundingBox();
      const logo = await home.boundingBox();
      assert.ok(last && logo && last.y < logo.y + logo.height, "Keep the header on one line");
      assert.ok(logo.width >= 48 && last.x + last.width <= width, "Fit the header on screen");
    }
    assert.ok(
      await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(({ status }) => status === "loaded");
      }),
      "Load the site font under the page’s own policy",
    );
    // Astro once dropped the line break before a link and joined it to the previous word.
    const joined = await page
      .locator("main p a, footer p a")
      .evaluateAll((links) =>
        links
          .filter(
            ({ previousSibling, nextSibling }) =>
              /[\w,.]$/.test(previousSibling?.textContent ?? "") ||
              /^\w/.test(nextSibling?.textContent ?? ""),
          )
          .map((link) => link.textContent),
      );
    assert.deepEqual(joined, [], "Keep a space around each link");
    const social = await page.locator('meta[property="og:image"]').getAttribute("content");
    assert.match(social ?? "", /^https:\/\/tuki\.run\/_astro\/social\..+\.png$/);
    const img = page.locator("main picture img");
    const alt = (await img.getAttribute("alt")) ?? "";
    assert.match(alt, /blocking two tasks/i, "Describe the task that blocks the others");
    await checkWorkspace(img, width < 640 ? "/board-phone." : "/board.", true);
    await checkDeviceLinks(page.locator("main"), "https://docs.tuki.run");
    const box = await img.boundingBox();
    assert.ok(box && box.width >= Math.min(width * 0.8, 1000));
    const pitch = await page.locator(".pitch").boundingBox();
    assert.ok(
      pitch && box.y >= pitch.y + pitch.height && box.y < 900,
      "Show the board below the introduction in the first viewport",
    );
    assert.ok(await page.getByRole("link", { name: "Apache-2.0" }).isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.close();
  const license = await fetch(origin + "/fonts/schibsted-grotesk-OFL.txt");
  assert.match(await license.text(), /SIL OPEN FONT LICENSE/i, "Publish the font’s license");
  await checkShots(browser, origin);
}

// Loading every screenshot up front once tripled the phone download.
async function checkShots(browser: Browser, origin: string) {
  for (const javaScriptEnabled of [true, false]) {
    const page = await browser.newPage({
      javaScriptEnabled,
      viewport: { width: 390, height: 844 },
    });
    await page.goto(origin, { waitUntil: "networkidle" });
    const shots = await page.locator(".shot img").all();
    assert.equal(shots.length, 4);
    const loaded = (img: Locator) => img.evaluate((el: HTMLImageElement) => el.naturalWidth > 0);
    if (javaScriptEnabled)
      for (const shot of shots) assert.equal(await loaded(shot), false, "Wait for the reader");
    const height = () => page.evaluate(() => document.body.scrollHeight);
    const before = await height();
    for (const shot of shots) {
      await shot.locator("..").scrollIntoViewIfNeeded();
      // Decoding an image that never starts loading would wait forever.
      for (let i = 0; i < 50 && !(await loaded(shot)); i++) await page.waitForTimeout(100);
      assert.ok(await loaded(shot), "Load each screenshot on the way down");
      assert.ok(await shot.evaluate((el) => el.checkVisibility()), "Show each loaded screenshot");
    }
    assert.equal(await height(), before, "Reserve the space for each screenshot");
    await page.close();
  }
}

runPreview("website", checkWebsite).catch(reportFailure);
