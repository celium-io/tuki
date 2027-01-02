import assert from "node:assert/strict";
import { promptPeer } from "@tuki/testing/paths";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PNG } from "pngjs";
import {
  chromium,
  _electron as electron,
  expect,
  type Page,
  type ElectronApplication,
} from "@playwright/test";
import { workspaceWindow } from "../../../e2e/fixtures/desktop-window.ts";
import { verifyFFmpeg } from "./ffmpeg.ts";
import { existingServer } from "../src/main/launcher.ts";
import desktop from "../package.json" with { type: "json" };

type Distribution = { app: string; resources: string; exe: string };
const distributions: Partial<Record<NodeJS.Platform, Distribution>> = {
  win32: {
    app: "release/win-unpacked/Tuki (Beta).exe",
    resources: "resources",
    exe: ".exe",
  },
  darwin: {
    app: "release/mac-arm64/Tuki.app/Contents/MacOS/Tuki",
    resources: "../Resources",
    exe: "",
  },
  linux: {
    app: "release/linux-unpacked/tuki-desktop",
    resources: "resources",
    exe: "",
  },
};
const platform = distributions[process.platform];
assert(platform, "No packaged smoke test for " + process.platform);

// Run the distribution from an unrelated working directory without developer tools on PATH.
const executablePath = resolve(process.argv[2] ?? platform.app);
const resources = join(dirname(executablePath), platform.resources);
// macOS signing changes the dylib. Its original bytes are checked in afterPack.
if (process.platform !== "darwin") verifyFFmpeg(resources);
assert.match(
  readFileSync(join(resources, "app-update.yml"), "utf8"),
  /updaterCacheDirName: tuki-updater/,
);
const node = "runtime/node" + platform.exe;
if (process.platform === "darwin") {
  const bundle = resolve(resources, "../..");
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  assert.equal(
    execFileSync(
      "/usr/bin/plutil",
      ["-extract", "CFBundleDisplayName", "raw", join(bundle, "Contents/Info.plist")],
      { encoding: "utf8" },
    ).trim(),
    "Tuki (Beta)",
  );
  const info = spawnSync("/usr/bin/codesign", ["-dv", bundle], { encoding: "utf8" });
  assert.equal(info.status, 0);
  assert.match(info.stderr, /^Signature=adhoc$/m);

  const dist = join(
    dirname(createRequire(import.meta.url).resolve("electron/package.json")),
    "dist",
  );
  for (const [source, packaged] of [
    ["LICENSE", "LICENSE.electron.txt"],
    ["LICENSES.chromium.html", "LICENSES.chromium.html"],
  ] as const)
    execFileSync("/usr/bin/cmp", [join(dist, source), join(resources, packaged)]);

  // Inspect the signed bundles, independently of the signer's configuration.
  function entitlements(app: string) {
    const input = execFileSync("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", app]);
    const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input });
    return JSON.parse(json.toString());
  }
  const jit = { "com.apple.security.cs.allow-jit": true };
  const app = {
    ...jit,
    "com.apple.security.device.audio-input": true,
    "com.apple.security.device.bluetooth": true,
    "com.apple.security.device.camera": true,
    "com.apple.security.device.print": true,
    "com.apple.security.device.usb": true,
    "com.apple.security.personal-information.location": true,
  };
  assert.deepEqual(entitlements(bundle), app, "Tuki.app");
  const expected: Record<string, Record<string, boolean>> = {
    "Tuki Helper.app": app,
    "Tuki Helper (GPU).app": jit,
    "Tuki Helper (Renderer).app": jit,
    "Tuki Helper (Plugin).app": {
      "com.apple.security.cs.allow-unsigned-executable-memory": true,
      "com.apple.security.cs.disable-library-validation": true,
    },
  };
  const frameworks = join(bundle, "Contents/Frameworks");
  const helpers = readdirSync(frameworks).filter((name) => name.endsWith(".app"));
  assert.ok(helpers.includes("Tuki Helper (Renderer).app"));
  for (const name of helpers) {
    assert.ok(Object.hasOwn(expected, name), "Unexpected helper " + name);
    assert.deepEqual(entitlements(join(frameworks, name)), expected[name], name);
  }
}
await using cleanup = new AsyncDisposableStack();
const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "Tuki smoke ")));
// Windows can briefly retain file handles after Electron and its server exit.
cleanup.defer(() => rm(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
if (process.platform === "linux" && !process.argv[2]) {
  const deb = resolve(
    "release",
    "Tuki-" + (process.env.TUKI_VERSION || desktop.version) + "-linux-amd64.deb",
  );
  const pkg = join(cwd, "deb");
  execFileSync("dpkg-deb", ["--raw-extract", deb, pkg]);
  assert.ok(existsSync(join(pkg, "opt/Tuki/resources/bin/tuki")));
  const control = readFileSync(join(pkg, "DEBIAN/control"), "utf8");
  assert.match(control, /^Package: tuki$/m);
  assert.match(control, /^Depends: .*libasound2t64\s*\|\s*libasound2(?:,|$)/m);
  assert.match(control, /^Depends: .*libgtk-3-0/m);
  const launcher = readFileSync(join(pkg, "usr/share/applications/tuki.desktop"), "utf8");
  assert.match(launcher, /^Name=Tuki \(Beta\)$/m);
  assert.match(launcher, /^Exec="?\/opt\/Tuki\/tuki-desktop\b/m);
  assert.ok(existsSync(join(pkg, "opt/Tuki/tuki-desktop")));
  assert.match(
    readFileSync(join(pkg, "DEBIAN/preinst"), "utf8"),
    /--remove tuki \/opt\/Tuki\/tuki/,
  );
  assert.match(readFileSync(join(pkg, "DEBIAN/postinst"), "utf8"), /\/usr\/bin\/tuki-desktop/);
}
const profile = join(cwd, "Profile");
const project = join(cwd, "Sample project");
const running = join(profile, "running.json");
mkdirSync(profile);
mkdirSync(project);
writeFileSync(join(profile, "projects.json"), JSON.stringify([project]));
const env: Record<string, string> = {
  TEMP: join(cwd, "Temp"),
  TMP: join(cwd, "Temp"),
  TMPDIR: join(cwd, "Temp"),
  HOME: cwd,
  USERPROFILE: cwd,
  APPDATA: join(cwd, "Roaming"),
  LOCALAPPDATA: join(cwd, "Local"),
  CODEX_HOME: join(cwd, "Codex"),
  CLAUDE_CONFIG_DIR: join(cwd, "Claude"),
  TUKI_DATA_DIR: profile,
  TUKI_WORKSPACE: project,
  TUKI_BACKGROUND_WINDOW: "1",
};
if (process.platform === "win32") {
  const { SystemRoot, ComSpec, PATHEXT } = process.env;
  assert.ok(SystemRoot && ComSpec && PATHEXT);
  Object.assign(env, { SystemRoot, ComSpec, PATHEXT, PATH: join(SystemRoot, "System32") });
} else {
  env.PATH = "/usr/bin:/bin";
  if (process.env.DISPLAY) env.DISPLAY = process.env.DISPLAY;
  if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY;
}
mkdirSync(env.CODEX_HOME!);
mkdirSync(env.TEMP!);
mkdirSync(env.CLAUDE_CONFIG_DIR!);
const run = (file: string, ...args: string[]) =>
  execFileSync(join(resources, file), args, {
    env,
    cwd,
    windowsHide: true,
    encoding: "utf8",
    timeout: 30000,
  }).trim();
const cli = "bin/tuki" + platform.exe;
const bundleVersion = process.env.TUKI_VERSION || desktop.version;
assert.equal(run(cli, "--version"), "tuki " + bundleVersion);
const doctor = JSON.parse(run(cli, "doctor", "--json"));
assert.equal(doctor.version, bundleVersion);
assert.equal(doctor.runtime, true);
assert.equal(doctor.web, true);
const update = spawnSync(join(resources, cli), ["update", "--recover"], {
  env,
  cwd,
  encoding: "utf8",
});
assert.notEqual(update.status, 0);
assert.match(update.stderr, /Update the bundled CLI with Tuki desktop/);
if (process.platform === "linux") {
  assert.equal(run("../tuki-desktop", "--cli", "--version"), "tuki " + bundleVersion);
  assert.equal(
    run("../tuki-desktop", "--no-sandbox", "--cli", "--version"),
    "tuki " + bundleVersion,
  );
}
const npm = (...args: string[]) =>
  run(node, join(resources, "runtime/node_modules/npm/bin/npm-cli.js"), ...args);
assert.match(readFileSync(join(resources, "LICENSE"), "utf8"), /Apache License/);
assert.match(readFileSync(join(resources, "runtime/LICENSE"), "utf8"), /Node.js/);
assert.match(
  readFileSync(join(resources, "runtime/node_modules/npm/LICENSE"), "utf8"),
  /Artistic License/,
);
const notices = readFileSync(join(resources, "runtime/THIRD-PARTY-NOTICES.txt"), "utf8");
assert.match(
  notices,
  /\nblake2b_simd 1\.0\.5\nMIT License\n\nCopyright \(c\) 2018 Jack O'Connor\n\nPermission is hereby granted/,
);
for (const required of [
  "FFmpeg-source.tar.gz",
  "crates.io/api/v1/crates/option-ext/",
  "@fontsource-variable/inter",
  "pdfjs-dist ",
  "electron-updater ",
  "argparse ",
  "sax ",
  "graceful-fs ",
  "lazy-val ",
  "react ",
  "tokio ",
])
  assert.ok(notices.includes(required), required);
assert.doesNotMatch(notices, /^@napi-rs\/canvas[ -]/m);
if (process.platform === "darwin") {
  for (const crate of ["objc2 0.6.5", "objc2-encode 4.1.0", "objc2-foundation 0.3.2"]) {
    const notice = notices.split("\n" + crate + "\n")[1];
    assert.ok(notice, crate);
    assert.match(
      notice,
      /^MIT License\n\nCopyright \(c\) Mads Marquart[^\n]*\n\nPermission is hereby granted/,
    );
  }
}
assert.equal(npm("--version"), "11.20.0");
assert.equal(existsSync(join(resources, "adapters")), false);
const sample = "sample-" + crypto.randomUUID().slice(0, 8);

// Serve a real npm tarball locally. The normal desktop install, agent registration
// and launch must all succeed with the bundled runtime.
const name = "example-peer";
const version = "1.0.0";
// Node cannot strip TypeScript inside node_modules. Build the disposable npm bin first.
const manifest = {
  name,
  version,
  type: "module",
  bin: { [name]: "prompt.js" },
  // npm keeps its live log in this folder. Packing it fails if the log grows.
  files: ["prompt.js"],
};
writeFileSync(join(cwd, "package.json"), JSON.stringify(manifest));
writeFileSync(join(cwd, "prompt.js"), stripTypeScriptTypes(readFileSync(promptPeer, "utf8")));
const tar = readFileSync(join(cwd, npm("pack", "--silent", "--offline")));
await using registry = createServer((req, res) => {
  if (req.url === "/peer.tgz") return res.end(tar);
  const dist = { tarball: env.npm_config_registry + "peer.tgz" };
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      name,
      "dist-tags": { latest: version },
      versions: { [version]: { ...manifest, dist } },
    }),
  );
});
registry.listen(0, "127.0.0.1");
await once(registry, "listening");
const address = registry.address();
assert.ok(address && typeof address !== "string");
env.npm_config_registry = "http://127.0.0.1:" + address.port + "/";

const speech = join(resources, "speech");
if (process.platform === "win32") {
  // Windows loads the native icon from disk, outside the app archive.
  const chunks = join(resources, "app.asar.unpacked", "out", "main", "chunks");
  const icon = readdirSync(chunks).find((name) => /^tuki-.*\.ico$/.test(name));
  assert.ok(icon, "Missing Windows window and tray icon");
  const ico = readFileSync(join(chunks, icon));
  const sizes = new Set<number>();
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const size = ico[entry] || 256;
    const start = ico.readUInt32LE(entry + 12);
    const frame = PNG.sync.read(ico.subarray(start, start + ico.readUInt32LE(entry + 8)));
    assert.deepEqual([frame.width, frame.height], [size, size]);
    sizes.add(size);
  }
  for (const size of [16, 20, 24, 28, 32, 40, 48, 64, 256])
    assert.ok(sizes.has(size), `Missing ${size}px Windows icon`);

  // The speech process loads this native module from outside the app archive.
  const { version, OfflineRecognizer } = createRequire(join(speech, "engine.js"))(
    "sherpa-onnx-node",
  );
  assert.equal(version, desktop.dependencies["sherpa-onnx-node"]);
  assert.equal(typeof OfflineRecognizer, "function");
  // Loading this one needs a graphics driver.
  const whisper = "@fugood/node-whisper-win32-x64-vulkan";
  assert.equal(
    createRequire(join(speech, "engine.js"))(whisper + "/package.json").version,
    desktop.optionalDependencies[whisper],
  );
  const speechNotices = readFileSync(join(speech, "NOTICES.txt"), "utf8");
  assert.ok(speechNotices.includes("sherpa-onnx " + version));
  assert.ok(speechNotices.includes("whisper.node " + desktop.optionalDependencies[whisper]));
  assert.ok(readFileSync(join(speech, "onnxruntime-notices.txt"), "utf8").trim());
  assert.ok(existsSync(join(speech, "node_modules", whisper, "index.node")));
} else {
  assert.equal(existsSync(speech), false, "Speech binaries ship only on Windows");
}

const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const peer = (page: Page) => page.getByRole("button", { name: /^Select model, Example peer(,|$)/ });

// Simulate the Windows installer's opt-in only in our own unpacked build.
const pending = join(resources, "review-contexts.pending");
let expectReview = !process.argv[2] && process.platform === "win32";
if (expectReview) {
  const skill = join(env.CLAUDE_CONFIG_DIR!, "skills", sample);
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: " + sample + "\ndescription: Check sample headings.\n---\nCheck headings.\n",
  );
  mkdirSync(pending);
  cleanup.defer(() => {
    if (existsSync(pending)) rmdirSync(pending);
  });
}

async function launch<T>(
  check: (app: ElectronApplication, page: Page) => Promise<T>,
  expectedRoot = project,
  binary = executablePath,
) {
  const app = await electron.launch({
    executablePath: binary,
    env,
    cwd,
    args: ["--user-data-dir=" + profile],
  });
  let result: T;
  try {
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await app.evaluate(({ app }) => app.getName()), "Tuki (Beta)");
    assert.equal(await app.evaluate(({ app }) => app.getPath("sessionData")), profile);
    assert.equal(
      await app.evaluate(({ app }) => app.getVersion()),
      process.env.TUKI_VERSION || desktop.version,
    );
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    // Without its own menu, a Mac closes or reloads the workspace with ⌘W or ⌘R.
    const menu = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.items.flatMap(({ submenu }) =>
        (submenu?.items ?? []).map(({ role, accelerator }) => [role?.toLowerCase(), accelerator]),
      ),
    );
    if (process.platform === "darwin") {
      assert.deepEqual(
        menu?.find(([role]) => role === "close"),
        ["close", "Shift+Command+W"],
      );
      assert.equal(
        menu?.some(([role]) => role?.includes("reload")),
        false,
      );
    } else assert.equal(menu, undefined);
    const page = await workspaceWindow(app, 20_000);
    const review = page.getByRole("dialog", { name: "Context Unifier" });
    if (expectReview) {
      await expect(review.getByText("Off", { exact: true })).toBeVisible();
      assert.equal(existsSync(pending), false);
      await review.getByRole("checkbox", { name: sample + " · Global" }).check();
      await review.getByRole("button", { name: "Enable and sync" }).click();
      await expect(review.getByText("On", { exact: true })).toBeVisible();
      const shared = join(env.CODEX_HOME!, "skills", sample, "SKILL.md");
      assert.equal(
        readFileSync(shared, "utf8"),
        readFileSync(join(env.CLAUDE_CONFIG_DIR!, "skills", sample, "SKILL.md"), "utf8"),
      );
      await review.getByRole("button", { name: "Stop syncing" }).click();
      await review.getByRole("button", { name: "Confirm stop" }).click();
      await expect(review.getByText("Off", { exact: true })).toBeVisible();
      assert.equal(existsSync(shared), false, "Stopping should detach the imported skill");
      await review.getByRole("button", { name: "Close review" }).click();
      await page.getByRole("button", { name: "Close settings" }).click();
      await page.reload();
      expectReview = false;
    }
    await expect(composer(page)).toBeVisible();
    await expect(review).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.tuki.projects()), {
      root: expectedRoot,
      projects: expectedRoot === project ? [project] : [project, expectedRoot],
    });
    result = await check(app, page);
  } finally {
    await app.close();
  }
  assert.equal(existsSync(running), false, "Electron quit before the server released the profile");
  return result;
}
const answer = (page: Page) =>
  expect(page.getByText("Before receipt", { exact: true })).toBeVisible({ timeout: 15000 });
await launch(async (app, page) => {
  const picker = page.getByRole("button", { name: /^Select model\b/ });
  // A system-wide CLI can be detected even with an empty Tuki profile.
  const choose = page.getByRole("button", { name: /^Choose (?:an|another) agent$/ });
  await expect(choose).toBeVisible();
  await expect(choose).toBeEnabled();
  await expect(picker).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.tuki.agents.list()), []);
  await composer(page).fill("/");
  await composer(page).fill("Waiting for setup");
  await composer(page).press("Enter");
  await expect(page.getByRole("status").filter({ has: choose })).toContainText(
    "Message not sent. Your draft is still here.",
  );
  await expect(composer(page)).toHaveValue("Waiting for setup");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await page.evaluate(() => window.tuki.projects());
  await expect(page.locator(".error-strip")).toHaveCount(0);
  await composer(page).clear();
  const receipt = join(cwd, "received.jsonl");
  const backup = join(cwd, "Example.tuki");
  await app.evaluate(
    ({ dialog }, { backup, entry }) => {
      const original = globalThis.fetch;
      globalThis.fetch = (url, options) =>
        String(url).endsWith("/registry.json")
          ? Promise.resolve(Response.json({ agents: [entry] }))
          : original(url, options);
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: backup });
    },
    {
      backup,
      entry: {
        id: name,
        name: "Example peer",
        version,
        distribution: { npx: { package: name + "@" + version, args: [receipt] } },
      },
    },
  );
  const review = app.waitForEvent("window");
  const installing = page.evaluate(
    async ({ name, version }) => {
      await window.tuki.agents.catalog();
      await window.tuki.agents.install(name, version);
    },
    { name, version },
  );
  const dialog = await review;
  await expect(dialog.locator("dl")).toContainText(name + "@" + version);
  await dialog.getByRole("button", { name: "Trust and enable" }).click();
  await installing;
  await page.reload();
  await picker.click({ timeout: 10000 });
  await page.getByRole("option", { name: "Example peer", exact: true }).click({ timeout: 10000 });
  await expect(peer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  const browser = await chromium.launch();
  try {
    const web = await browser.newPage();
    const { port } = JSON.parse(readFileSync(join(profile, "web.json"), "utf8"));
    const { serverVersion } = JSON.parse(readFileSync(running, "utf8"));
    const buildVersion = await app.evaluate(({ app }) => app.getVersion());
    assert.equal(serverVersion, buildVersion);
    assert.ok(await existingServer(profile, buildVersion), "Another window can attach");
    await assert.rejects(existingServer(profile, "0.0.0-incompatible"), /incompatible/);
    const { origin, pair } = await page.evaluate(() =>
      window.tuki.managePhones!({ action: "pairLocal" }),
    );
    assert.equal(origin, "http://127.0.0.1:" + port);
    await web.goto(origin + "/").catch(() => assert.fail("Web client failed to load"));
    await web.getByLabel("Private pairing link").fill(origin + "/#pair=" + pair);
    await web.getByRole("button", { name: "Pair device" }).click();
    await expect(composer(web)).toBeVisible();
    await expect(web.getByText("Example peer", { exact: true })).toBeVisible();
    await expect(web.getByRole("button", { name: /^Select model\b/ })).toHaveCount(0);
    await composer(page).fill("early");
    await composer(page).press("Enter");
    await answer(page);
    await answer(web);
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).prompt[0].text, "early");
    assert.equal(await page.evaluate(() => window.tuki.backups!.export()), backup);
    assert.ok(readFileSync(backup).length > 0);
  } finally {
    await browser.close();
  }
});
const crumb = (page: Page) => page.locator(".center .crumb span");
const projects = (page: Page) => page.getByRole("navigation", { name: "Projects" });
const scratchDraft = "Keep this No Project draft";
async function saveDraft(page: Page, text: string) {
  // The server publishes a sidebar row only after the blank composer is saved.
  const active = projects(page).locator('.thread-name[aria-current="page"]');
  await expect(peer(page)).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await expect(active).toHaveCount(0);
  await composer(page).fill(text);
  await expect(active).toBeVisible();
}
const { scratch, selected } = await launch(async (_app, page) => {
  await answer(page);
  // Keep both new threads on the local peer, including during agent preparation.
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  const provider = page.getByRole("button", { name: "Default model", exact: true });
  await provider.click();
  await page.getByRole("option", { name: "Example peer", exact: true }).click();
  await expect(provider).toHaveText("Example peer · Agent default");
  await page.keyboard.press("Escape");
  await projects(page)
    .getByRole("button", { name: "New thread in No Project", exact: true })
    .click();
  await expect(crumb(page)).toHaveText("No Project");
  await saveDraft(page, scratchDraft);
  const scratch = await crumb(page).getAttribute("title");
  assert.ok(scratch);
  assert.equal(dirname(scratch), join(profile, "managed", "scratch"));
  const selected = await page.evaluate(() => localStorage.getItem("tuki.selectedThread"));
  assert.ok(selected);
  // Reopen an older selection so falling back to the newest thread cannot pass.
  await page.getByRole("button", { name: "New thread in Sample project" }).click();
  await expect(crumb(page)).toHaveAttribute("title", project);
  await saveDraft(page, "Newer project draft");
  assert.notEqual(await page.evaluate(() => localStorage.getItem("tuki.selectedThread")), selected);
  await page.keyboard.press("Control+n");
  await expect(composer(page)).toHaveValue("");
  await expect(crumb(page)).toHaveAttribute("title", project);
  await projects(page)
    .locator("section")
    .filter({ has: page.getByRole("button", { name: "No Project", exact: true }) })
    .locator(".thread-name")
    .click();
  await expect(crumb(page)).toHaveAttribute("title", scratch);
  await expect(composer(page)).toHaveValue(scratchDraft);
  assert.equal(await page.evaluate(() => localStorage.getItem("tuki.selectedThread")), selected);
  // Leave an unsaved composer open at quit. A fresh process must still open the saved draft.
  await page.keyboard.press("Control+n");
  await expect(composer(page)).toHaveValue("");
  await expect(crumb(page)).toHaveText("No Project");
  await expect(crumb(page)).not.toHaveAttribute("title", scratch);
  assert.notEqual(await page.evaluate(() => sessionStorage.getItem("lastThread")), selected);
  assert.equal(await page.evaluate(() => localStorage.getItem("tuki.selectedThread")), selected);
  return { scratch, selected };
});
delete env.TUKI_WORKSPACE;
let restartBinary = executablePath;
let installedShortcut: string | undefined;
if (process.env.TUKI_TEST_INSTALLER === "1") {
  assert.equal(process.platform, "win32");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  const installer = resolve("release", "Tuki-Setup-" + process.env.TUKI_VERSION + "-x64.exe");
  const installed = join(process.env.LOCALAPPDATA!, "Programs", "Tuki");
  assert.ok(!existsSync(installed));
  execFileSync(installer, ["/S"], { timeout: 120000 });
  restartBinary = join(installed, "Tuki (Beta).exe");
  assert.ok(existsSync(restartBinary));
  const legacy = join(installed, "Tuki.exe");
  assert.ok(!existsSync(legacy));
  const uninstaller = join(installed, "Uninstall Tuki (Beta).exe");
  assert.ok(existsSync(uninstaller));
  const programs = join(process.env.APPDATA!, "Microsoft", "Windows", "Start Menu", "Programs");
  const shortcut = join(programs, "Tuki (Beta).lnk");
  assert.ok(existsSync(shortcut));
  installedShortcut = shortcut;
  assert.ok(!existsSync(join(programs, "Tuki.lnk")));
  cleanup.defer(async () => {
    execFileSync(uninstaller, ["/S"], { timeout: 120000 });
    await expect
      .poll(() => existsSync(restartBinary) || existsSync(legacy) || existsSync(shortcut), {
        timeout: 30000,
      })
      .toBe(false);
    assert.ok(existsSync(profile));
  });
  assert.ok(existsSync(join(process.env.LOCALAPPDATA!, "tuki-updater", "installer.exe")));
  const config = join(installed, "resources", "app-update.yml");
  const expected = readFileSync(config, "utf8");
  writeFileSync(config, "stale");
  execFileSync(installer, ["--updated", "/S"], { timeout: 120000 });
  assert.equal(readFileSync(config, "utf8"), expected);
  // Simulate the old executable path with the same installer on a disposable runner.
  renameSync(restartBinary, legacy);
  execFileSync(installer, ["--updated", "/S"], { timeout: 120000 });
  assert.equal(
    statSync(legacy, { bigint: true }).ino,
    statSync(restartBinary, { bigint: true }).ino,
  );
}
await launch(
  async (app, page) => {
    if (installedShortcut) {
      const shortcut = await app.evaluate(
        ({ shell }, path) => shell.readShortcutLink(path),
        installedShortcut,
      );
      assert.equal(shortcut.target.toLowerCase(), restartBinary.toLowerCase());
      assert.equal(shortcut.appUserModelId, "app.tuki.desktop");
    }
    await expect(crumb(page)).toHaveText("No Project");
    await expect(crumb(page)).toHaveAttribute("title", scratch);
    await expect(projects(page).locator(".thread-name")).toHaveCount(3);
    await expect(composer(page)).toHaveValue(scratchDraft);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("lastThread")), selected);
    // The saved project still has a sidebar menu when the selected thread is in No Project.
    await expect(
      projects(page).getByRole("button", {
        name: "Project actions for Sample project",
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: /^Project actions(?: for No Project)?$/ }),
    ).toHaveCount(0);
  },
  scratch,
  restartBinary,
);
console.log(
  "Packaged desktop, web, opt-in agents, npm install, scripted turn, backup and No Project restart passed.",
);
