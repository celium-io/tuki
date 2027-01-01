import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import {
  checkBrowserChart,
  checkVisualInventory,
  setVisualViewport,
  visualDirectory,
} from "./visuals.ts";
import { prepareCoverage } from "./story-coverage.ts";
import { checkStoryInventory } from "./story-states.ts";

test("Storybook rejects a clamped layout or capture before checking baselines", async () => {
  const viewport = { width: 1100, height: 800 };
  const runner = { width: 1024, height: 720 };
  const page = (layout: typeof viewport, image: typeof viewport) => ({
    setViewportSize: async (size: typeof viewport) => assert.deepEqual(size, viewport),
    evaluate: async () => layout,
    screenshot: async () => PNG.sync.write(new PNG({ ...image })),
  });
  await assert.rejects(
    setVisualViewport(page(runner, viewport)),
    /layout expected 1100x800, got 1024x720/,
  );
  await assert.rejects(
    setVisualViewport(page(viewport, runner)),
    /screenshot expected 1100x800, got 1024x720/,
  );
  await assert.rejects(
    setVisualViewport({ ...page(viewport, viewport), setViewportSize: async () => {} }, true),
    /layout expected 320x800, got 1100x800/,
  );
});

test("the browser capture needs both the streamed chart and its attachment thumbnail", async () => {
  const id = "workspace-browser--screenshot-attached";
  for (const platform of ["win32", "darwin"]) {
    const image = await readFile(new URL(id + ".png", visualDirectory(platform)));
    checkBrowserChart(image, id);

    const stream = PNG.sync.read(image);
    stream.data.fill(0, stream.width * 100 * 4, stream.width * 380 * 4);
    assert.throws(() => checkBrowserChart(PNG.sync.write(stream), id), /Missing browser chart bar/);

    // Blanking just the 24 × 24 thumbnail fits within the whole-image pixel budget.
    const thumbnail = PNG.sync.read(image);
    for (let y = 407; y < 431; y++) {
      const start = (y * thumbnail.width + 11) * 4;
      thumbnail.data.fill(0, start, start + 24 * 4);
    }
    assert.throws(
      () => checkBrowserChart(PNG.sync.write(thumbnail), id),
      /Missing chart thumbnail/,
    );
  }
});

test("removing a required state and its baseline still fails the built inventory", async () => {
  const files = await readdir(new URL("./visuals/", import.meta.url));
  const ids = new Set(
    files.filter((file) => file.endsWith(".png")).map((file) => file.slice(0, -4)),
  );
  checkStoryInventory(ids);
  for (const id of [
    "workspace-phone--disconnect-pending",
    "workspace-files-and-changes--turn-comparison",
    "chat-message--copy-reset",
    "workspace-client--full-access-confirmation",
    "workspace-client--more-suggestions",
    "workspace-github--issue-draft",
    "workspace-git-suggestions--review",
    "workspace-git-suggestions--suggested-text",
    "workspace-publish--hook-failure",
    "workspace-home--recover-prompt",
    "workspace-personal-apps--builder-failure",
    "workspace-personal-apps--builder-preview",
    "workspace-personal-apps--builder-unavailable",
    "workspace-personal-apps--edit-design",
    "workspace-personal-apps--visual-designer",
    "workspace-personal-apps--phone-arrange",
    "workspace-personal-apps--recover-design",
    "workspace-personal-apps--phone-restore",
  ]) {
    const reduced = new Set(ids);
    assert.ok(reduced.delete(id));
    assert.throws(
      () => checkStoryInventory(reduced),
      new RegExp("Missing required built states: " + id),
    );
  }
});

test("A story added or dropped by the build cannot bypass baseline review", async () => {
  const files = await readdir(new URL("./visuals/", import.meta.url));
  const ids = files.filter((file) => file.endsWith(".png")).map((file) => file.slice(0, -4));
  assert.ok(ids.includes("workspace-client--account-terminal"));
  await checkVisualInventory(ids);
  await assert.rejects(
    checkVisualInventory([...ids, "unreviewed-story"]),
    /Missing: unreviewed-story/,
  );
  await assert.rejects(
    checkVisualInventory(ids.filter((id) => id !== "workspace-client--account-terminal")),
    /Stale: workspace-client--account-terminal/,
  );
});

test("a matching Windows image cannot substitute for another renderer's baseline", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-visuals-"));
  const root = pathToFileURL(dir.path + "/");
  assert.equal(visualDirectory("win32", root).href, root.href);
  for (const platform of ["darwin", "linux", "freebsd"] as const) {
    assert.equal(visualDirectory(platform, root).href, root.href + platform + "/");
  }
  const image = PNG.sync.write(new PNG({ width: 1, height: 1 }));
  await writeFile(new URL("story.png", root), image);
  await assert.rejects(checkVisualInventory(["story"], root), /ENOENT.*darwin/);
  const mac = new URL("darwin/", root);
  await mkdir(mac);
  await assert.rejects(checkVisualInventory(["story"], root), /darwin.*Missing: story/);
  await writeFile(new URL("old.png", mac), image);
  await assert.rejects(checkVisualInventory(["story"], root), /darwin.*Stale: old/);
  await writeFile(new URL("story.png", mac), image);
  await rm(new URL("old.png", mac));
  await checkVisualInventory(["story"], root);
  await mkdir(new URL("linux/", root));
  await assert.rejects(checkVisualInventory(["story"], root), /linux.*Missing: story/);
  await rm(new URL("story.png", root));
  await assert.rejects(checkVisualInventory(["story"], root), /win32.*Missing: story/);
});

test("CI refuses a request to record new visual baselines", () => {
  const result = spawnSync(process.execPath, ["visuals.ts"], {
    cwd: import.meta.dirname,
    env: { ...process.env, CI: "true", TUKI_UPDATE_VISUALS: "1" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CI cannot update visual baselines/);
});

test("Named client exports have Storybook references", async () => {
  const root = new URL("../../../libs/client/src/", import.meta.url);
  const components = new Map<string, string>();
  const stories = [];
  for (const file of await readdir(root, { recursive: true })) {
    if (!file.endsWith(".tsx")) continue;
    const source = await readFile(new URL(file.replaceAll("\\", "/"), root), "utf8");
    if (file.endsWith(".stories.tsx")) {
      stories.push(source);
      continue;
    }
    for (const [, component] of source.matchAll(
      /^export (?:default )?(?:function|const) ([A-Z]\w*)\b/gm,
    )) {
      components.set(component!, file);
    }
  }
  assert.ok(components.size > 0 && stories.length > 0);
  const missing = [];
  for (const [name, file] of components) {
    if (!stories.some((s) => new RegExp("(?:<|component:\\s*)" + name + "\\b").test(s)))
      missing.push(file + " · " + name);
  }
  assert.deepEqual(
    missing,
    [],
    "Add a rendered component fixture to Storybook for " + missing.join(", "),
  );
});

test("story workers retain out-of-order counters and reject duplicate or empty reports", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-coverage-"));
  await writeFile(join(dir.path, "stale.json"), "{}");
  const save = await prepareCoverage(dir.path);
  const frame = (value: string) => ({ evaluate: async () => value }) as Parameters<typeof save>[1];
  await Promise.all([save(1, frame('{"second":1}')), save(0, frame('{"first":1}'))]);
  await assert.rejects(save(0, frame('{"other":1}')), /EEXIST/);
  await assert.rejects(save(2, frame("{}")), /No instrumented/);
  assert.deepEqual((await readdir(dir.path)).sort(), ["0.json", "1.json"]);
  assert.equal(await readFile(join(dir.path, "0.json"), "utf8"), '{"first":1}');
  assert.equal(await readFile(join(dir.path, "1.json"), "utf8"), '{"second":1}');
});
