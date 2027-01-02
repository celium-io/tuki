import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "@playwright/test";
import {
  beacon,
  checkDeviceLinks,
  checkWorkspace,
  imageSource,
  reportFailure,
  runPreview,
} from "../../../.github/quality/site-preview.ts";
import { moved } from "../moved.ts";
import { sidebar, type SidebarItem } from "../sidebar.ts";
import { checkGuideVisuals } from "./visuals.ts";

const built = process.argv[2] === "--built";
const docs = resolve(import.meta.dirname, "..");
function pagePaths(items: SidebarItem[]): string[] {
  return items.flatMap((item) => (typeof item === "string" ? [item] : pagePaths(item.items)));
}
const pages = pagePaths(sidebar);

async function checkFit(dialog: Locator) {
  const fit = await dialog.evaluate(async (el) => {
    const img = el.querySelector("img");
    const button = el.querySelector("button");
    if (!img || !button) throw new Error("Missing workspace image or Close button");
    await img.decode();
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
    const image = img.getBoundingClientRect();
    const close = button.getBoundingClientRect();
    const ratio = img.naturalWidth / img.naturalHeight;
    return {
      fits:
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight &&
        close.top >= 0 &&
        close.left >= 0 &&
        close.right <= innerWidth &&
        close.bottom <= image.top &&
        image.left >= 0 &&
        image.right <= innerWidth &&
        image.bottom <= innerHeight,
      distortion: Math.abs(image.width - image.height * ratio),
      size: image.width / Math.min(innerWidth, (innerHeight - close.height) * ratio),
    };
  });
  assert.ok(fit.fits, "Show the entire workspace and Close button without scrolling");
  assert.ok(fit.distortion < 1, "Keep the workspace aspect ratio");
  assert.ok(fit.size >= 0.9, "Use the available screen space");
}

async function exercise(page: Page, slug: string) {
  if (slug === "index") {
    const content = page.locator(".tuki-home");
    const workspace = content.locator("picture img");
    assert.ok(await workspace.isVisible(), "Show the workspace without opening a disclosure");
    const viewport = page.viewportSize();
    assert.ok(viewport, "Missing preview viewport");
    const { width, height } = viewport;
    const alt = (await workspace.getAttribute("alt")) ?? "";
    assert.ok(
      /phone/i.test(alt) && /watch/i.test(alt) && /reply/i.test(alt),
      "Describe the phone approval and the watch’s Reply action",
    );
    const src = await checkWorkspace(
      workspace,
      width < 640 ? "/workspace-chat." : "/workspace-review.",
      built,
    );
    await checkDeviceLinks(content);
    const box = await workspace.boundingBox();
    assert.ok(box, "Missing workspace image bounds");
    assert.ok(box.width >= Math.min(width * 0.72, 680), "Workspace is too small to read");
    assert.ok(box.y + Math.min(box.height, height / 3) <= height, "Workspace is below the fold");
    if (width === 390) {
      const layout = () =>
        content.evaluate((home) =>
          [...home.querySelectorAll("picture img, .tuki-caption, .tuki-guides img")].map((el) => {
            const rect = el.getBoundingClientRect();
            return [rect.width, rect.height, Math.round(rect.top + scrollY)];
          }),
        );
      const before = await layout();
      await page.evaluate(() => window.scrollTo(0, 270));
      await page.setViewportSize({ width, height: 716 });
      assert.deepEqual(await layout(), before, "Changing browser bar height moved the screenshots");
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    const expand = content.getByRole("button", {
      name: "Expand workspace image",
    });
    assert.ok(await expand.isVisible(), "Missing keyboard control for workspace zoom");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const motion = await page.evaluateHandle(() => {
      const preview = document.querySelector<HTMLElement>("#workspace-preview");
      if (!preview) throw new Error("Missing workspace preview");
      const properties: string[] = [];
      preview.addEventListener("transitionrun", (event) => {
        properties.push(event.propertyName);
      });
      return properties;
    });
    await expand.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Tuki workspace" });
    const zoom = dialog.locator("img");
    await zoom.waitFor();
    await checkFit(dialog);
    assert.equal(await zoom.evaluate(imageSource), src);
    const enlarged = await zoom.boundingBox();
    assert.ok(enlarged && enlarged.width > box.width, "Zoom must enlarge the image");
    assert.ok(
      await motion.evaluate((properties) => properties.includes("transform")),
      "Animate zoom",
    );
    if (width === 390) {
      await page.setViewportSize({ width: 844, height: 390 });
      await checkFit(dialog);
      await page.setViewportSize({ width, height });
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(
      await expand.evaluate((el) => el === document.activeElement),
      "Return focus after zoom",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await motion.evaluate((properties) => {
      properties.length = 0;
    });
    await expand.click();
    await checkFit(dialog);
    assert.deepEqual(await motion.jsonValue(), [], "Respect reduced motion");
    await motion.dispose();
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "hidden" });
    for (const href of ["/nightly", "/quickstart", "/guides/files-and-git"]) {
      await content.locator(`a[href="${href}"]`).waitFor();
    }
    for (const guide of ["handoffs", "queue", "usage"]) {
      const img = content.locator(`a[href="/guides/${guide}"] img`);
      await img.scrollIntoViewIfNeeded();
      const sized = await img.evaluate(async (element: HTMLImageElement) => {
        await element.decode();
        // With sizes="auto" the browser rounds density-corrected CSS dimensions.
        // Compare the selected resource at its encoded resolution instead.
        const selected = new Image();
        selected.src = element.currentSrc;
        await selected.decode();
        const ratio = selected.naturalWidth / selected.naturalHeight;
        const reserved =
          Number(element.getAttribute("width")) / Number(element.getAttribute("height"));
        return element.srcset && Math.abs(reserved - ratio) < 0.01;
      });
      assert.ok(sized, guide + " needs responsive thumbnails with reserved space");
    }
    if (width === 390) {
      for (const size of [
        { width, height: 716 },
        { width: 412, height: 700 },
        { width: 639, height },
      ]) {
        await page.setViewportSize(size);
        const inline = await workspace.boundingBox();
        await expand.press("Enter");
        await checkFit(dialog);
        const full = await zoom.boundingBox();
        assert.ok(
          inline && full && full.width > inline.width,
          `Zoom at ${size.width}×${size.height}`,
        );
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      await page.setViewportSize(viewport);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  if (slug === "index" && built) {
    await page.getByRole("button", { name: "Search" }).click();
    await page.locator(".pagefind-ui__search-input").fill("queue");
    await page.locator('.pagefind-ui__result-link[href^="/guides/queue"]').first().waitFor();
    await page.keyboard.press("Escape");
  }
  if (slug === "desktop-and-web") {
    const setup = page.locator('main a[href="/nightly#run-from-source"]');
    assert.match(await setup.innerText(), /Windows, macOS and Linux/);
  }
  if (slug === "nightly") {
    const headings = await page.locator("main h2").allTextContents();
    const source = headings.findIndex((text) => text.includes("Run from source"));
    const installer = headings.findIndex((text) => text.includes("Check and install"));
    assert.ok(installer >= 0 && installer < source, "Show the installer before source setup");
    // The page has several sets of tabs. Only this one builds Tuki.
    const setup = page.locator("starlight-tabs").filter({ hasText: "moon setup" });
    for (const [name, path, install] of [
      ["Windows", "$env:Path", "& (moon bin pnpm) install --frozen-lockfile"],
      ["macOS and Linux", "export PATH", '"$(moon bin pnpm)" install --frozen-lockfile'],
    ] as const) {
      await setup.getByRole("tab", { name, exact: true }).click();
      const code = await setup
        .getByRole("tabpanel", { name, exact: true })
        .locator("pre")
        .innerText();
      const tools = code.indexOf("moon setup");
      const node = code.indexOf(path);
      assert.ok(tools >= 0 && node > tools && code.indexOf(install) > node, name + " setup");
      const main = await page.locator("main").innerText();
      assert.ok(
        main.indexOf(install) < main.indexOf("moon run desktop:start"),
        "Install before launching",
      );
    }
    const start = page.locator("starlight-tabs").filter({ hasText: "web:start" });
    await start.getByRole("tab", { name: "Web", exact: true }).click();
    const web = await start.getByRole("tabpanel", { name: "Web" }).innerText();
    assert.match(web, /moon run web:start/);
    assert.match(web, /tuki pair --local/);
    assert.match(web, /Keep the one-use link private/);
    assert.match(web, /Keep the terminal open/);
  }
  if (slug === "guides/watch" || slug === "guides/computers")
    assert.match(await page.locator("main").innerText(), /in development/i, "Label the preview");
  if (slug === "reference/features") {
    const search = page.locator("#feature-query");
    await search.fill("screenshot");
    const visible = page.locator(".tuki-finder li:visible");
    await visible
      .filter({ hasText: /browser/i })
      .first()
      .waitFor();
    assert.ok((await visible.count()) < pages.length - 1, "Search did not narrow the list");
    for (const term of ["Apple Watch", "Wear OS", "Dictate"]) {
      await search.fill(term);
      assert.ok(
        await visible.locator('a[href="/guides/watch"]').isVisible(),
        term + " should find the watch preview",
      );
    }
    await search.fill("no-such-feature-123");
    await page.getByText(/No matching guide/).waitFor();
    await search.fill("");
    assert.ok((await visible.count()) >= pages.length - 1, "Clearing search lost results");
  }
}

// The browser never sends the part after # to the server, so each page forwards its own old links.
async function checkMoved(browser: Browser, origin: string) {
  const page = await browser.newPage();
  const links = Object.entries(moved).flatMap(([from, sections]) =>
    Object.entries(sections).map(([old, target]) => ["/" + from + "#" + old, target] as const),
  );
  for (const [from, target] of links) {
    // Changing only the fragment would keep the current page and skip its script.
    await page.goto("about:blank");
    await page.goto(origin + from);
    await page.waitForURL(origin + target, { timeout: 8000 }).catch(() => {
      throw new Error(from + " opened " + page.url() + " instead of " + target);
    });
    const id = target.split("#")[1];
    if (id) await page.locator("main [id='" + id + "']").waitFor();
  }
  const [first] = links;
  assert.ok(first, "Expected moved sections");
  await page.goto(origin + first[0].split("#")[0]);
  await page.evaluate((hash) => (location.hash = hash), first[0].split("#")[1]!);
  await page.waitForURL(origin + first[1], { timeout: 8000 }).catch(() => {
    throw new Error("Forward " + first[0] + " when its page is already open");
  });
  console.log(links.length + " old section links reach their new place");
  if (built) {
    // Only Cloudflare and the built preview apply the redirects for whole pages.
    for (const hash of ["", "#save-a-visual-in-the-conversation"]) {
      await page.goto("about:blank");
      await page.goto(origin + "/guides/previews" + hash);
      await page.waitForURL(origin + "/guides/browser#preview-html", { timeout: 8000 });
      await page.locator("main #preview-html").waitFor();
    }
  }
  await page.close();
}

async function check(
  browser: Browser,
  origin: string,
  width: number,
  colorScheme: "light" | "dark",
) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme,
  });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // A blocked script or style only shows up as a console error.
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  for (const slug of pages) {
    const url = new URL(slug === "index" ? "/" : slug, origin);
    try {
      const source = readFileSync(resolve(docs, "src/content/docs", slug + ".mdx"), "utf8");
      const response = await page.goto(url.href, {
        waitUntil: "domcontentloaded",
      });
      assert.equal(response?.status(), 200);
      if (slug === "index") {
        const href = await page.locator('link[rel~="icon"]').getAttribute("href");
        assert.ok(href, "Link the docs favicon");
        const icon = await page.request.get(new URL(href, url).href);
        assert.equal(icon.status(), 200);
        const bytes = await icon.body();
        assert.deepEqual(bytes, readFileSync(resolve(docs, "public/images/icon.svg")));
        assert.equal(new URL(href, url).searchParams.get("v"), hash("sha256", bytes).slice(0, 12));
      }
      // The header allows inline scripts only because this meta policy narrows them.
      if (built) {
        const policy = await page
          .locator('meta[http-equiv="content-security-policy"]')
          .getAttribute("content");
        const prefix = `script-src 'self' 'wasm-unsafe-eval' ${beacon} ${beacon}/`;
        assert.ok(policy && policy.startsWith(prefix), "Missing or unexpected script policy");
        assert.match(policy.slice(prefix.length), /^( 'sha256-[^']+')+$/);
      }
      const title = source.match(/^title: (.+)$/m)?.[1]?.replace(/^["']|["']$/g, "");
      assert.ok(title, "Missing page title");
      await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.ok(
        await page.evaluate(() =>
          [...document.fonts].some(
            (font) => font.family.includes("Inter") && font.status === "loaded",
          ),
        ),
        "Inter did not load",
      );
      assert.ok(
        await page.locator(".tuki-banner").getByText("Source preview", { exact: true }).isVisible(),
        "Missing preview notice",
      );
      await exercise(page, slug);
      await checkGuideVisuals(page, slug);
      const html = await page.locator('a[href^="/"][href*=".html"]').count();
      assert.equal(html, 0, "Link pages without .html so Cloudflare serves them directly");
      // Images inside a closed disclosure may not exist in the DOM yet.
      for (const [, title, body] of source.matchAll(
        /<summary>(.+?)<\/summary>([\s\S]*?)<\/details>/g,
      )) {
        if (!body?.includes("/images/")) continue;
        assert.ok(title, "Missing image disclosure title");
        await page.locator("main").getByText(title, { exact: true }).click();
      }
      for (const img of await page.locator('main img[src^="/images/"][src$=".png"]').all()) {
        const name = await img.getAttribute("src");
        await img.scrollIntoViewIfNeeded();
        const sized = await img.evaluate(async (el: HTMLImageElement) => {
          await el.decode();
          return (
            Number(el.getAttribute("width")) === el.naturalWidth &&
            Number(el.getAttribute("height")) === el.naturalHeight
          );
        });
        assert.ok(sized, name + " needs its intrinsic dimensions before loading");
        if (slug !== "index") {
          assert.ok((await img.getAttribute("alt"))?.trim(), name + " needs alt text");
          assert.equal(
            await img.evaluate((el) => el.closest("a")?.getAttribute("href")),
            name,
            "Link to the full screenshot",
          );
        }
      }
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "Page overflow",
      );
      assert.deepEqual(errors, []);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(width + "px " + url.href + " — " + message, {
        cause: error,
      });
    }
  }
  console.log(pages.length + " pages passed at " + width + "px in " + colorScheme + " mode");
  await page.close();
}

async function checkDocs(browser: Browser, origin: string) {
  if (built) {
    const moved = await fetch(origin + "/guides/first-fix", {
      redirect: "manual",
    });
    assert.equal(moved.status, 301, "Keep the old first-fix link working");
    assert.equal(moved.headers.get("location"), "/", "Redirect first-fix to the home page");
  }
  await check(browser, origin, 1440, "light");
  await check(browser, origin, 390, "dark");
  await checkMoved(browser, origin);
}

runPreview("docs", checkDocs, built ? undefined : Number(process.argv[2] || 4322)).catch(
  reportFailure,
);
