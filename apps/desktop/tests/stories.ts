import type { StoryIndex } from "storybook/internal/types";
import assert from "node:assert/strict";
import { _electron as electron, expect, type Page, type Route } from "@playwright/test";
import { preview } from "vite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCoverage } from "./story-coverage.ts";
import { checkVisual, checkVisualInventory, setVisualViewport } from "./visuals.ts";
import {
  checkPhoneLayout,
  checkStoryAssertions,
  checkStoryInventory,
  checkStoryResult,
  readStoryCalls,
} from "./story-states.ts";

type StoryWindow = typeof window & {
  __STORYBOOK_PREVIEW__: {
    currentRender: {
      phase: string;
      channel: {
        last(event: "storyFinished"): [{ storyId: string; status: string }] | undefined;
        last(event: "playFunctionThrewException"): [Error] | undefined;
      };
    };
  };
};

const require = createRequire(import.meta.url);
const axe = require.resolve("axe-core/axe.min.js");
async function checkAccessibility(page: Page, id: string) {
  await page.addScriptTag({ path: axe });
  const violations = await page.evaluate(async () => {
    const { violations } = await (
      window as typeof window & { axe: typeof import("axe-core") }
    ).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return violations.map(({ id, nodes }) => [
      id,
      nodes.map(({ target, failureSummary }) => [target, failureSummary]),
    ]);
  });
  if (violations.length) console.error("A11Y", id, JSON.stringify(violations));
  expect(violations, id).toEqual([]);
}

const coverage = process.argv.includes("--coverage");
const outDir = join("../../libs/client", coverage ? "storybook-coverage" : "storybook-static");
const { entries }: StoryIndex = JSON.parse(await readFile(join(outDir, "index.json"), "utf8"));
const stories = Object.values(entries).filter((entry) => entry.type === "story");
expect(stories.length).toBeGreaterThan(0);
// These controls live inside larger components. A named export check cannot
// detect a missing interaction or a story excluded by the build.
expect(
  stories.filter((s) => !s.tags?.includes("play-fn")).map((s) => s.id),
  "Stories without play assertions",
).toEqual([]);
const interactions = new Set(stories.map((s) => s.id));
checkStoryInventory(interactions);
await checkVisualInventory(interactions);
for (const id of [
  "workspace-contexts--explorer",
  "workspace-contexts--unavailable",
  "workspace-contexts--local-skills",
  "workspace-contexts--replaced-skills",
  "workspace-session-setup--settings",
  "workspace-session-setup--unavailable",
  "workspace-session-setup--empty",
  "workspace-session-setup--stale-reply",
  "workspace-session-setup--manual-overrides",
  "workspace-session-setup--retry-discovery",
  "workspace-session-setup--mixed-choices",
  "workspace-session-setup--changed-during-save",
])
  expect(interactions.has(id), id).toBe(true);
for (const scenario of [
  "rich-suggestion",
  "suggested-command",
  "live-agent-work",
  "restored-agent-work",
  "uncertain-delivery",
  "uncertain-checkpoint",
  "timeline",
  "restored-checkpoint",
  "reused-session-ids",
  "retrying-delivery",
  "preview-session-state",
  "unknown-session-state",
  "session-status",
  "session-summary",
  "checkpoint-excerpt",
  "nested-agent",
  "directed-message",
  "unknown-extension",
  "background-after-idle",
  "agent-handoff",
  "forked-thread",
  "forked-phone",
  "approval-review",
  "next-message-model",
  "image-only-snapshot",
  "agent-timestamp",
  "session-options",
  "pending-session-setup",
  "listing-only",
  "providers",
  "providers-unavailable",
  "provider-update-review",
  "provider-disable-review",
  "provider-invalid",
  "resume-without-replay",
  "commands",
  "media",
  "warning",
  "draft-attachments",
  "edit-queue",
  "delegated-queue",
  "share-files",
  "background-approval",
  "preview-account",
  "account-question",
  "account-challenge",
  "account-sign-out-review",
  "account-terminal",
  "account-unavailable",
  "account-external-login",
  "account-not-required",
  "account-failure",
  "account-pending",
  "form",
  "authentication-link",
  "historical-child",
  "workspace-tools",
  "review-idle-agents",
  "revoke-workspace-tools",
  "child-approval",
])
  expect(interactions.has("workspace-client--" + scenario), scenario).toBe(true);

assert.equal(interactions.size, stories.length, "Duplicate built story ID");
const saveCoverage = coverage ? await prepareCoverage() : undefined;
const queue = stories.entries();
const failures: string[] = [];
const visualChecks = new Set<string>();
const server = await preview({
  configFile: false,
  build: { outDir },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const url =
  "http://127.0.0.1:" + (server.httpServer.address() as import("node:net").AddressInfo).port;

try {
  // Each next() claims one whole story synchronously. Keep recording serial.
  const parallel =
    availableParallelism() >= (process.env.CI ? 4 : 6) && process.env.TUKI_UPDATE_VISUALS !== "1";
  const results = await Promise.allSettled(
    parallel ? [runStories(true), runStories(false)] : [runStories(true)],
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
  expect(failures).toEqual([]);
  expect(visualChecks, "Every built story must complete a visual check").toEqual(interactions);
} finally {
  await server.close();
}

async function runStories(first: boolean) {
  const root = await mkdtemp(join(tmpdir(), "tuki-stories-"));
  const env: Record<string, string> = { ...process.env, TUKI_DATA_DIR: root, TUKI_WORKSPACE: root };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    // Electron loads this entry as CommonJS. Keep its emitted code in the disposable profile.
    const entry = join(root, "story-window.cjs");
    const source = await readFile(new URL("./story-window.ts", import.meta.url), "utf8");
    await writeFile(entry, stripTypeScriptTypes(source));
    app = await electron.launch({
      executablePath: require("electron"),
      args: [
        "--user-data-dir=" + root,
        "--force-device-scale-factor=1",
        // Subpixel text rendering depends on the display and GPU of the host.
        "--disable-lcd-text",
        "--disable-accelerated-2d-canvas",
        // A GPU places pixel art differently from a hosted runner without one.
        // On macOS its offscreen compositor can also drop a correctly drawn canvas.
        "--disable-gpu-compositing",
        entry,
      ],
      env,
    });
    const page = await app.firstWindow();
    await setVisualViewport(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await cdp.send("Emulation.setLocaleOverride", { locale: "en-US" });
    await page.clock.setFixedTime(new Date("2026-12-18T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    if (first) await checkRunner(page);
    let phone = false;
    let finished = 0;
    for (const [index, { id, tags }] of queue) {
      try {
        // V8 can keep every earlier page. The window once grew past 4 GB and stopped responding.
        if (finished++ % 25 === 0) await cdp.send("HeapProfiler.collectGarbage");
        const narrow = tags?.includes("phone") ?? false;
        checkPhoneLayout(id, narrow);
        if (phone !== narrow) {
          await setVisualViewport(page, narrow);
          phone = narrow;
        }
        await page.goto(url + "/iframe.html?instrument=true&viewMode=story&id=" + id);
        // Wait in the renderer. A populated DOM can still be in Storybook's preparation phase.
        await page.waitForFunction(
          () => (window as StoryWindow).__STORYBOOK_PREVIEW__?.currentRender?.phase === "finished",
          undefined,
          { timeout: 30000 },
        );
        const result = await page.evaluate(() => {
          const channel = (window as StoryWindow).__STORYBOOK_PREVIEW__.currentRender.channel;
          const finish = channel.last("storyFinished")?.[0];
          const error = channel.last("playFunctionThrewException")?.[0];
          return {
            id: finish?.storyId,
            status: finish?.status,
            error: error?.message ?? (error ? String(error) : undefined),
          };
        });
        expect(result, id).toEqual({ id, status: "success", error: undefined });
        const calls = await page.evaluate(readStoryCalls, id);
        checkStoryAssertions(id, calls);
        await checkStoryResult(page, id);
        if (phone) {
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
            id,
          ).toBeLessThanOrEqual(320);
        }
        // Dialogs render in portals and icon-only buttons have no text content.
        await expect(
          page
            .locator(
              'body.sb-show-main #storybook-root :is(button,input,textarea,select,svg,img,iframe,a,summary,canvas):visible, body.sb-show-main [role="dialog"]:visible, body.sb-show-main #storybook-root :text-matches(".+"):visible',
            )
            .first(),
          id,
        ).toBeVisible();
        // A portal-only story leaves its mounted React root empty.
        await expect(page.locator("#storybook-root"), id).toBeAttached();
        await checkAccessibility(page, id);
        visualChecks.add(await checkVisual(page, id));
        if (saveCoverage) await saveCoverage(index, page);
        console.log("Passed", id);
      } catch (error) {
        // A dead window fails every later story. Report why it closed instead.
        if (page.isClosed())
          throw new Error("The story window closed during " + id, { cause: error });
        if (id === "workspace-phone--conversation")
          console.error(
            "Phone reply readiness",
            await page
              .evaluate(() => ({
                raw:
                  document.querySelector(".phone")?.textContent?.includes("**river trail**") ??
                  false,
                formatted: [...document.querySelectorAll(".phone strong")].some(
                  (node) => node.textContent === "river trail",
                ),
                assets: performance
                  .getEntriesByType("resource")
                  .filter((entry) => /\/(?:WorkArea|Answer)-/.test(new URL(entry.name).pathname))
                  .map((entry) => ({
                    asset: new URL(entry.name).pathname.split("/").at(-1),
                    start: entry.startTime,
                    duration: entry.duration,
                  })),
              }))
              .catch(() => undefined),
          );
        const detail = await page
          .locator("body")
          .innerText()
          .catch(() => "");
        // Keep a concise failure beside the passes even when CI truncates stderr.
        console.log("Failed", id, String(error).split("\n", 1)[0]!.slice(0, 240));
        console.error("Story details", id, detail.slice(0, 450), String(error).slice(0, 900));
        failures.push(id);
        // A stuck window makes every later story wait for its full timeout.
        if (failures.length >= 20)
          throw new Error("Stopped after 20 failed stories", { cause: error });
      }
    }

    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function checkRunner(page: Page) {
  // An iframe element alone must not pass the HTML visual's readiness check.
  await page.setContent('<iframe title="Test progress" sandbox="allow-scripts"></iframe>');
  await assert.rejects(checkStoryResult(page, "chat-html-visual--interactive"), /Completed checks/);
  await page.setContent(
    '<iframe title="Test progress" sandbox="allow-scripts" srcdoc="&lt;h2&gt;Completed checks&lt;/h2&gt;&lt;input aria-label=&quot;Checks&quot; type=&quot;range&quot; min=&quot;0&quot; max=&quot;32&quot; value=&quot;24&quot;&gt;&lt;progress value=&quot;24&quot; max=&quot;32&quot;&gt;&lt;/progress&gt;"></iframe>',
  );
  await checkStoryResult(page, "chat-html-visual--interactive");
  await page.goto(url);
  await expect(page.locator("#storybook-explorer-tree")).toBeAttached();
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(8, 11, 22)");
  // Hold the mono font to prove xterm cannot mount with fallback metrics.
  const terminalStory = "workspace-terminal--search";
  const font = /jetbrains-mono.*\.woff2/;
  const releaseFont = Promise.withResolvers<void>();
  const pendingFonts: Promise<void>[] = [];
  const holdFont = (route: Route) => {
    const pending = (async () => {
      if (
        route
          .request()
          .frame()
          .url()
          .includes("id=" + terminalStory)
      )
        await releaseFont.promise;
      await route.continue();
    })();
    pendingFonts.push(pending);
    return pending;
  };
  await page.route(font, holdFont);
  try {
    await Promise.all([
      page.waitForRequest(
        (request) =>
          font.test(request.url()) &&
          request
            .frame()
            .url()
            .includes("id=" + terminalStory),
      ),
      page.goto(url + "/iframe.html?instrument=true&viewMode=story&id=" + terminalStory, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    await expect(page.locator(".xterm")).toHaveCount(0);
    releaseFont.resolve();
    await page.waitForFunction(
      () => (window as StoryWindow).__STORYBOOK_PREVIEW__?.currentRender?.phase === "finished",
      undefined,
      { timeout: 30000 },
    );
    await checkStoryResult(page, terminalStory);
    await checkVisual(page, terminalStory);
  } finally {
    releaseFont.resolve();
    await Promise.all(pendingFonts);
    await page.unroute(font, holdFont);
  }
}
