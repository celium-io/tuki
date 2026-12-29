// Run from the worktree root while moon run docs:dev is serving this checkout, or pass
// --built [docs|website] after building. The site performance tasks append --lighthouse.
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import type { SidebarItem } from "../../../../apps/docs/sidebar.ts";

const built = process.argv[2] === "--built";
const target = built ? (process.argv[3] ?? "docs") : "docs";
assert.ok(target === "docs" || target === "website");
const site = target;
const docs = resolve("apps/docs");
const beacon = "https://static.cloudflareinsights.com/beacon.min.js";
function pagePaths(items: SidebarItem[]): string[] {
  return items.flatMap((item) => (typeof item === "string" ? [item] : pagePaths(item.items)));
}
const pages =
  site === "docs" ? pagePaths((await import("../../../../apps/docs/sidebar.ts")).sidebar) : [];

// Exercise the built page’s script policies without contacting Cloudflare or recording a visit.
async function checkAnalytics(browser: Browser, origin: string) {
  const page = await browser.newPage();
  await page.route("https://static.cloudflareinsights.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "window.beaconLoaded = true",
    }),
  );
  await page.goto(origin);
  for (const [src, expected] of [
    [beacon, true],
    [beacon + "/v123", true],
    [beacon + ".other", false],
  ] as const) {
    const loaded = await page.evaluate(
      (src) =>
        new Promise<boolean>((resolve) => {
          const script = document.createElement("script");
          const target = Object.assign(window, { beaconLoaded: false });
          script.src = src;
          script.onload = script.onerror = () => resolve(target.beaconLoaded);
          document.head.append(script);
        }),
      src,
    );
    assert.equal(loaded, expected, origin + " script policy for " + src);
  }
  await page.close();
}

async function imageSource(img: HTMLImageElement) {
  await img.decode();
  return img.currentSrc;
}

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

async function checkWorkspace(img: Locator, width: number) {
  const src = await img.evaluate(imageSource);
  const alt = (await img.getAttribute("alt")) ?? "";
  if (site === "website")
    assert.match(alt, /blocking two tasks/i, "Describe the task that blocks the others");
  else
    assert.ok(
      /phone/i.test(alt) && /watch/i.test(alt) && /reply/i.test(alt),
      "Describe the phone approval and the watch’s Reply action",
    );
  const visible = await img.evaluate((el: HTMLImageElement) => {
    const box = el.getBoundingClientRect();
    const expectedHeight = (box.width * el.naturalHeight) / el.naturalWidth;
    return (
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      box.width > 0 &&
      box.height > 0 &&
      Math.abs(box.height - expectedHeight) <= 1
    );
  });
  assert.ok(visible, "The workspace screenshot must be visible at its natural aspect ratio");
  const [narrow, wide] =
    site === "website" ? ["board-phone.", "board."] : ["workspace-chat.", "workspace-review."];
  const expected = "/" + (width < 640 ? narrow : wide);
  assert.ok(decodeURIComponent(src).includes(expected), src);
  assert.equal(await img.getAttribute("fetchpriority"), "high");
  if (built) assert.ok(src.endsWith(".webp"), src);
  const reserved = await img.evaluate((el: HTMLImageElement) => {
    const source = el.parentElement?.querySelector("source");
    if (!source) return false;
    const active = matchMedia(source.media).matches ? source : el;
    return (
      Number(active.getAttribute("width")) === el.naturalWidth &&
      Number(active.getAttribute("height")) === el.naturalHeight
    );
  });
  assert.ok(reserved, "Reserve the selected workspace screenshot's intrinsic dimensions");
  return src;
}

async function checkDeviceLinks(home: Locator, prefix = "") {
  const phone = home.locator(`a[href="${prefix}/guides/phone"]`);
  const watch = home.locator(`a[href="${prefix}/guides/watch"]`);
  assert.ok(await phone.isVisible(), "Link to phone pairing from the home page");
  assert.ok(await watch.isVisible(), "Link to the watch preview from the home page");
  assert.match(
    await watch.innerText(),
    /in development/i,
    "Label the watch preview beside its link",
  );
}

async function exercise(page: Page, slug: string) {
  if (slug === "index") {
    const content = page.locator(".tuki-home");
    const workspace = content.locator("picture img");
    assert.ok(await workspace.isVisible(), "Show the workspace without opening a disclosure");
    const viewport = page.viewportSize();
    assert.ok(viewport, "Missing preview viewport");
    const { width, height } = viewport;
    const src = await checkWorkspace(workspace, width);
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
    assert.match(web, /Never share it/);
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

// New guides need a visible example by default. Keep references and downloads scannable.
const textPages = new Set([
  "nightly",
  "reference/cli",
  "reference/configuration",
  "reference/features",
  "reference/shortcuts",
  "troubleshooting",
]);

const illustratedSections: Record<string, string[]> = {
  "desktop-and-web": ["what-stays-in-sync"],
  "guides/apps": [
    "create-an-app",
    "publish-a-draft",
    "edit-the-design",
    "describe-your-app",
    "recover-a-draft-or-restore-a-version",
    "add-and-edit-records",
    "app-chat",
  ],
  "guides/computers": ["link-two-computers", "switch-computers", "start-a-remote-thread"],
  quickstart: ["review-an-edit"],
  "agents/setup": ["choose-an-agent", "sign-in"],
  "agents/models": [
    "choose-a-model-or-mode",
    "sort-models-by-coding-score",
    "change-speed-and-approvals",
    "use-more-than-one-account",
    "try-multiple-accounts-in-preview",
  ],
  "agents/context-unifier": ["choose-what-to-share", "save-project-context"],
  "agents/sessions": ["set-instructions-and-folders", "explore-contexts"],
  "agents/permissions": [
    "review-an-action",
    "answer-a-question",
    "allow-workspace-tools",
    "control-agent-messages",
  ],
  "agents/delegation": [
    "choose-where-the-task-runs",
    "follow-the-result",
    "continue-after-a-restart",
  ],
  "guides/board": [
    "add-a-task",
    "link-tasks-that-wait-for-each-other",
    "compare-time-and-resources",
  ],
  "guides/browser": ["fit-a-wide-page", "read-a-pdf", "compare-two-screenshots", "preview-html"],
  "guides/browser-feedback": ["select-an-element", "review-the-screenshot"],
  "guides/handoffs": ["switch-in-place", "fork-or-rewind"],
  "guides/projects": [
    "create-or-open-a-project",
    "remove-a-project-from-the-list",
    "switch-projects-before-sending",
    "find-linked-resources",
  ],
  "guides/activity": ["read-the-totals", "follow-a-turn"],
  "guides/messages": ["add-files-pull-requests-and-skills", "follow-the-work", "read-a-reply"],
  "guides/plans": ["decline-a-proposed-plan", "if-the-plan-changed"],
  "guides/dictation": [
    "return-to-a-recording-on-windows",
    "choose-how-it-listens",
    "keep-your-exact-words",
  ],
  "guides/prompts": ["pin-phrases-you-use-often", "choose-where-suggestions-come-from"],
  "guides/attachments": ["draw-a-sketch", "share-a-board", "share-files-with-another-thread"],
  "guides/files": ["edit-a-file", "create-rename-or-delete-a-file"],
  "guides/files-and-git": [
    "read-each-change",
    "comment-on-changed-lines",
    "discard-a-working-change",
    "restore-one-agent-edit",
    "commit-a-reviewed-change",
  ],
  "guides/remotes": ["pull-changes", "publish-or-push-a-branch"],
  "guides/merge": ["compare-and-merge-branches", "resolve-a-merge"],
  "guides/github": [
    "draft-a-thread-from-an-issue",
    "follow-checks-from-a-thread",
    "compare-workflow-runs",
    "compare-failure-rates",
  ],
  "guides/reviews": [
    "start-a-line-discussion",
    "reply-to-a-review-thread",
    "resolve-a-discussion",
    "review-and-merge",
  ],
  "guides/usage": ["resume-after-a-usage-limit"],
  "guides/queue": [
    "change-waiting-messages",
    "steer-the-current-turn",
    "resolve-uncertain-delivery",
  ],
  "guides/threads": [
    "review-requests-across-projects",
    "see-every-project-in-home",
    "find-the-right-thread",
    "start-threads-from-a-numbered-reply",
    "set-a-thread-aside",
    "archive-or-delete",
  ],
  "guides/settings": [
    "find-a-setting",
    "choose-a-default-provider",
    "try-experimental-features-in-lab",
    "agent-access-and-speech",
  ],
  "guides/project-actions": [
    "save-a-command-as-a-button",
    "allow-unattended-runs",
    "record-a-local-check",
    "manage-builds-and-tests",
  ],
  "guides/workflows": [
    "run-two-reviews-in-parallel",
    "build-your-own-steps",
    "edit-a-saved-workflow",
    "resume-a-paused-trigger",
  ],
  "guides/phone": [
    "pair-your-phone",
    "continue-a-chat",
    "find-pending-requests",
    "disconnect-a-device",
  ],
  "guides/watch": ["turn-it-on", "answer-from-your-wrist"],
};

// The browser never sends the part after # to the server, so each page forwards its own old links.
async function checkMoved(browser: Browser, origin: string) {
  const { moved } = await import("../../../../apps/docs/moved.ts");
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

async function checkGuideVisuals(page: Page, slug: string) {
  if (slug === "index" || textPages.has(slug)) return;
  const shots = await page.locator("main").evaluate((main) => {
    let section = "";
    const images: Record<string, string[]> = Object.create(null);
    for (const el of main.querySelectorAll<HTMLElement>("h2, img, .guide-flow")) {
      if (el instanceof HTMLHeadingElement) section = el.id;
      else if (
        el.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        }) &&
        el.clientWidth &&
        el.clientHeight
      ) {
        if (el instanceof HTMLImageElement) {
          if (!el.getAttribute("src")?.startsWith("/images/") || !el.alt.trim()) continue;
          (images[section] ??= []).push(el.src);
        } else if (el.querySelectorAll("li").length >= 2) {
          (images[section] ??= []).push(el.innerText);
        }
      }
    }
    return images;
  });
  assert.ok(Object.keys(shots).length, "Show a screenshot or diagram beside the task");
  const used = new Set<string>();
  for (const section of illustratedSections[slug] ?? []) {
    const example = shots[section]?.find((src) => !used.has(src));
    assert.ok(example, "Show a distinct visual in #" + section);
    used.add(example);
  }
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

// Mirrors Cloudflare's static assets: _headers, _redirects and extensionless pages.
async function serveBuilt() {
  const dist = resolve("apps", site, "dist");
  assert.ok(existsSync(dist), "Run moon run " + site + ":build first");
  const rules: { pattern: string; headers: Record<string, string> }[] = [];
  for (const line of readFileSync(resolve(dist, "_headers"), "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: {} });
      continue;
    }
    const rule = rules.at(-1);
    const header = line.trim().match(/^([^:]+):\s*(.*)$/);
    assert.ok(rule && header?.[1] && header[2] !== undefined, "Invalid _headers entry");
    rule.headers[header[1]] = header[2];
  }
  const redirects =
    site === "website"
      ? []
      : readFileSync(resolve(dist, "_redirects"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [from, location, status] = line.split(/\s+/);
            assert.ok(from && location && status, "Invalid _redirects entry");
            return { from, location, status: Number(status) };
          });
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".xml": "application/xml",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
  };
  const server = createServer((request, response) => {
    if (!request.url) return response.writeHead(400).end();
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const redirect = redirects.find(({ from }) => from === path);
    if (redirect) return response.writeHead(redirect.status, { location: redirect.location }).end();
    let file = resolve(dist, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(dist + sep)) return response.writeHead(403).end();
    if (!extname(file)) file = resolve(file, "index.html");
    const found = existsSync(file) && extname(file);
    const headers: Record<string, string> = {
      "content-type": types[extname(found ? file : ".html")] ?? "text/plain",
    };
    for (const { pattern, headers: list } of rules)
      if (pattern === "/*" || (pattern.endsWith("/*") && path.startsWith(pattern.slice(0, -1))))
        Object.assign(headers, list);
    let body = readFileSync(found ? file : resolve(dist, "404.html"));
    if (
      found &&
      request.headers["accept-encoding"]?.includes("gzip") &&
      [".html", ".css", ".js", ".json", ".svg", ".xml", ".wasm"].includes(found)
    ) {
      headers["content-encoding"] = "gzip";
      body = gzipSync(body);
    }
    response.writeHead(found ? 200 : 404, headers);
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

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
    // The fallback font can be wider. The last link once wrapped below the logo on Linux.
    for (const spacing of ["normal", "0.05em"]) {
      const header = page.locator("header");
      await header.evaluate((node, value) => (node.style.letterSpacing = value), spacing);
      const last = await header.getByRole("link", { name: "GitHub" }).boundingBox();
      const logo = await page.getByRole("link", { name: "Tuki home" }).boundingBox();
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
    await checkWorkspace(img, width);
    await checkDeviceLinks(page.locator("main"), "https://docs.tuki.run");
    const box = await img.boundingBox();
    assert.ok(box && box.width >= Math.min(width * 0.8, 1000));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.close();
  const license = await fetch(origin + "/fonts/schibsted-grotesk-OFL.txt");
  assert.match(await license.text(), /SIL OPEN FONT LICENSE/i, "Publish the font’s license");
  await checkShots(browser, origin);
  await checkParrots(browser, origin);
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

async function checkParrots(browser: Browser, origin: string) {
  const flying = (el: Locator) => el.evaluate((node) => node.classList.contains("flying"));
  const open = async (reducedMotion: "reduce" | "no-preference") => {
    const page = await browser.newPage({
      reducedMotion,
      viewport: { width: 1440, height: 900 },
    });
    await page.clock.install();
    await page.goto(origin);
    const hero = page.locator(".stage [data-bird]");
    await hero.getByRole("button", { name: "New parrot" }).waitFor();
    // A short name keeps a failure readable.
    const bird = async () =>
      createHash("sha256")
        .update(await hero.locator("> svg").innerHTML())
        .digest("hex")
        .slice(0, 8);
    return { page, hero, bird };
  };
  // Without scripts the page still shows both birds and offers no dead button.
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(origin);
  assert.equal(await plain.locator("[data-bird] > svg path").first().isVisible(), true);
  assert.equal(await plain.locator("[data-bird]").count(), 2);
  assert.equal(await plain.locator("[data-bird] button:visible").count(), 0);
  await plain.close();

  {
    const { page, hero, bird } = await open("no-preference");
    const first = await bird();
    // The page can miss its first turn while it learns that the parrot is on screen.
    for (let i = 0; i < 80 && !(await flying(hero)); i++) await page.clock.runFor(200);
    assert.ok(await flying(hero), "Animate the change");
    assert.equal(await bird(), first, "Keep the old bird until the new one lands");
    await page.clock.runFor(1500);
    const second = await bird();
    assert.notEqual(second, first, "Change the parrot without a click");
    assert.equal(await flying(hero), false);
    await hero.getByRole("button").dblclick();
    await page.clock.runFor(1300);
    const third = await bird();
    assert.notEqual(third, second, "Change the parrot from its button");
    await page.clock.runFor(20000);
    assert.equal(await bird(), third, "Leave the parrot alone under the pointer");
    await page.mouse.move(0, 0);
    await page.clock.runFor(8000);
    assert.notEqual(await bird(), third, "Resume once the pointer leaves");
    await page.close();
  }
  {
    const { page, hero, bird } = await open("reduce");
    const first = await bird();
    await page.clock.runFor(20000);
    assert.equal(await bird(), first, "Leave the parrot still with reduced motion");
    await hero.getByRole("button").press("Enter");
    assert.notEqual(await bird(), first, "Swap the parrot at once with reduced motion");
    assert.equal(await flying(hero), false);
    assert.equal(await hero.locator(".head").evaluate((el) => el.getAnimations().length), 0);
    await page.close();
  }
}

async function main() {
  await using server = built ? await serveBuilt() : null;
  let origin: string;
  if (server) {
    const address = server.address();
    assert.ok(address && typeof address !== "string", "Missing preview server port");
    origin = "http://127.0.0.1:" + address.port;
    if (site === "docs") {
      const moved = await fetch(origin + "/guides/first-fix", {
        redirect: "manual",
      });
      assert.equal(moved.status, 301, "Keep the old first-fix link working");
      assert.equal(moved.headers.get("location"), "/", "Redirect first-fix to the home page");
    }
    assert.ok((await fetch(origin + "/")).headers.get("content-security-policy"), "Missing CSP");
  } else {
    const port = Number(process.argv[2] || 4322);
    assert(Number.isInteger(port) && port > 0 && port <= 65535, "Expected a local port number");
    origin = "http://localhost:" + port;
  }
  const browser = await chromium.launch();
  try {
    if (built) await checkAnalytics(browser, origin);
    if (site === "website") await checkWebsite(browser, origin);
    else {
      await check(browser, origin, 1440, "light");
      await check(browser, origin, 390, "dark");
      await checkMoved(browser, origin);
    }
  } finally {
    await browser.close();
  }
  if (built && process.argv.includes("--lighthouse")) {
    const { measure } = await import("../../../../.github/quality/site-performance.ts");
    // Ubuntu runners expose their sandbox-compatible Chrome through CHROME_BIN.
    await measure(site, origin, process.env.CHROME_BIN || chromium.executablePath());
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
