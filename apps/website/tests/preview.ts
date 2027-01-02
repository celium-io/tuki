import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { taskTemp } from "../../../.github/quality/clean.ts";
import assert from "node:assert/strict";
import type { Browser } from "@playwright/test";
import {
  checkDeviceLinks,
  checkWorkspace,
  reportFailure,
  runPreview,
} from "../../../.github/quality/site-preview.ts";

async function checkWebsite(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  for (const width of [320, 390, 639, 640, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal((await page.goto(origin))?.status(), 200);
    assert.equal(
      await page.getByRole("link", { name: "Docs", exact: true }).getAttribute("href"),
      "https://docs.tuki.run",
    );
    const preview = page.getByRole("link", { name: "Verify & install" }).first();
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
    assert.match(alt, /Four pinned bookmarks/);
    assert.match(alt, /Setup B gains 18 km\/h/);
    await checkWorkspace(img, "/apex.", true);
    assert.equal(
      await img.evaluate((el: HTMLImageElement) => el.naturalWidth),
      width < 640 ? 515 : 1030,
    );
    if (width === 1440) {
      const chart = page.frameLocator(".workspace iframe");
      await chart.getByRole("button", { name: "Turn 3" }).click({ timeout: 5000 });
      assert.equal(await chart.locator("output").innerText(), "+4 km/h at apex");
      await page.setViewportSize({ width: 840, height: 900 });
      assert.equal(await page.locator(".workspace iframe").isVisible(), false);
      await page.setViewportSize({ width, height: 900 });
    }
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Explore lap data|Enlarge workspace|fictional agents|simulated lap data|pair a phone|watch apps/i,
    );
    const menu = page.locator(".platforms");
    await page.locator("summary").click();
    assert.deepEqual(await menu.locator("a").allInnerTexts(), ["Windows", "macOS", "Linux"]);
    assert.equal(await menu.locator("a svg:visible").count(), 3);
    await page.keyboard.press("Escape");
    assert.equal(await menu.isVisible(), false);
    const bookmarks = page.getByRole("link", { name: "Bookmarks" });
    assert.ok(await bookmarks.isVisible());
    assert.equal(await bookmarks.getAttribute("href"), "https://docs.tuki.run/guides/bookmarks");
    await checkDeviceLinks(page.locator("main"), "https://docs.tuki.run");
    const box = await img.boundingBox();
    assert.ok(box && box.width >= Math.min(width * 0.8, 1000));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  const theme = page.getByLabel("Theme");
  const background = () =>
    page.locator("html").evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.emulateMedia({ colorScheme: "light" });
  const light = await background();
  await theme.selectOption("dark");
  const dark = await background();
  assert.notEqual(light, dark);
  await page.reload();
  assert.equal(await background(), dark);
  await page.emulateMedia({ colorScheme: "dark" });
  await theme.selectOption("light");
  assert.equal(await background(), light);
  await theme.selectOption("system");
  assert.equal(await background(), dark);
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await background(), light);
  await page.close();
  const license = await fetch(origin + "/fonts/schibsted-grotesk-OFL.txt");
  assert.match(await license.text(), /SIL OPEN FONT LICENSE/i, "Publish the font’s license");
  await checkDownloads(browser, origin);
}

async function checkDownloads(browser: Browser, origin: string) {
  const releases = "https://github.com/celium-io/tuki/releases";
  const api = "https://api.github.com/repos/celium-io/tuki/releases?*";
  const version = "0.1.0-nightly.20261231.1237";
  const commands: string[] = [];
  const windows = "Tuki-Setup-" + version + "-x64.exe";
  const mac = "Tuki-" + version + "-mac-arm64.dmg";
  const linux = "Tuki-" + version + "-linux-x86_64.AppImage";
  const deb = "Tuki-" + version + "-linux-amd64.deb";
  const cli = ["win32-x64", "darwin-arm64", "linux-x64"].map(
    (os) => "Tuki-CLI-" + version + "-" + os + ".zip",
  );
  const assets = [windows, mac, linux, deb, ...cli, "SHA256SUMS"].map((name) => ({
    name,
    state: "uploaded",
  }));
  const nightly = {
    tag_name: "v" + version,
    draft: false,
    prerelease: true,
    immutable: true,
    assets,
  };
  for (const [platform, expected, file] of [
    ["Windows", "Download for Windows", windows],
    ["macOS", "Download for macOS", mac],
    ["Linux", "Download for Linux", linux],
    ["Android", "View releases", deb],
    ["iPad", "View releases", deb],
    ["unknown", "View releases", deb],
  ] as const) {
    const page = await browser.newPage({
      userAgent:
        platform === "iPad" ? "Macintosh" : platform === "Android" ? "Linux Android" : platform,
    });
    page.setDefaultTimeout(5000);
    await page.addInitScript((os) => {
      Object.defineProperty(navigator, "userAgentData", {
        value: {
          platform: os === "Android" ? "Linux" : os === "iPad" ? "macOS" : os,
        },
      });
      Object.defineProperty(navigator, "maxTouchPoints", {
        value: os === "iPad" ? 5 : 0,
      });
    }, platform);
    let requests = 0;
    await page.route(api, (route) => {
      requests++;
      return route.fulfill({
        json: [{ ...nightly, tag_name: "v1.0.0" }, nightly],
      });
    });
    await page.route(releases + "/download/**", (route) => route.fulfill({ status: 204 }));
    await page.goto(origin);
    assert.equal(requests, 0);
    const primary = page.getByRole("link", { name: expected });
    assert.equal(await primary.getAttribute("href"), releases);
    const target = page.waitForRequest(releases + "/download/**");
    if (file === deb) {
      await page.getByRole("link", { name: "Downloads", exact: true }).click();
      await page.getByRole("link", { name: /\.deb/ }).click();
    } else await primary.click();
    assert.equal((await target).url(), releases + "/download/v" + version + "/" + file);
    assert.equal(requests, 1);
    if (platform === "Windows") {
      await page.evaluate(
        () =>
          Object.defineProperty(navigator, "clipboard", {
            value: {
              writeText(line: string) {
                document.body.dataset.copied = line;
              },
            },
          }) && undefined,
      );
      for (const kind of ["Desktop app", "CLI"]) {
        const isCli = kind === "CLI";
        await page.getByRole("radio", { name: kind }).check();
        assert.equal(await page.locator("[data-platform=deb]").isVisible(), !isCli);
        for (const [i, id] of ["windows", "mac", "linux"].entries()) {
          const row = page.locator("#" + id);
          const download = page.waitForRequest(releases + "/download/**");
          await row.locator(".files a:visible").first().click();
          assert.equal(
            (await download).url(),
            releases + "/download/v" + version + "/" + (isCli ? cli[i] : [windows, mac, linux][i]),
          );
          await row.getByRole("button").click();
          const line = await page.locator("body").getAttribute("data-copied");
          assert.equal(line, await row.locator("code:visible").innerText());
          assert.ok(
            line && line.includes("https://tuki.run/install." + (id === "windows" ? "ps1" : "sh")),
          );
          commands.push(line);
          assert.equal(line.includes(id === "windows" ? " -Cli" : " --cli"), isCli);
        }
      }
    }
    await page.close();
  }

  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  for (const reply of [
    { status: 403 },
    { json: [{ ...nightly, immutable: false }] },
    { json: [{ ...nightly, assets: assets.slice(0, -1) }] },
    { json: [{ ...nightly, assets: assets.slice(1) }] },
  ]) {
    await page.route(api, (route) => route.fulfill(reply));
    await page.goto(origin);
    await page.locator("summary").click();
    await page.locator(".platforms").getByRole("link", { name: "Windows" }).click();
    assert.equal(
      await page.getByRole("status").first().getByRole("link").getAttribute("href"),
      releases,
    );
    await page.unroute(api);
  }
  await page.close();
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(origin);
  assert.equal(
    await plain.getByRole("link", { name: "View releases" }).getAttribute("href"),
    releases,
  );
  assert.equal(await plain.locator("button:visible").count(), 0);
  assert.ok(await plain.locator("picture img").isVisible());
  await plain.getByRole("radio", { name: "CLI" }).check();
  assert.equal(await plain.locator("code.cli:visible").count(), 3);
  assert.equal(await plain.locator(".files a:visible").first().getAttribute("href"), releases);
  await plain.close();
  checkInstallers(commands, version);
}

// Exercise the published commands in disposable homes. Only downloads, platform
// detection, macOS extraction and Windows Setup are simulated.
function checkInstallers(commands: string[], version: string) {
  using tmp = mkdtempDisposableSync(join(taskTemp(), "site installer "));
  const cwd = tmp.path;
  const put = (name: string, text: string) => writeFileSync(join(cwd, name), text, { mode: 0o755 });
  const release = { immutable: true, draft: false, prerelease: true, tag_name: "v" + version };
  put(
    "releases",
    JSON.stringify([
      { ...release, immutable: false, tag_name: "v9.0.0-nightly.20260101.1" },
      release,
    ]),
  );
  for (const name of ["install.ps1", "install.sh"])
    copyFileSync(resolve("apps/website/dist", name), join(cwd, name));
  const windows = process.platform === "win32";
  const archive = (exe: string) => {
    for (const file of ["tuki", "runtime/node", "server/tuki-server"]) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      put(file + exe, "fixture");
    }
    const files = ["tuki" + exe, "runtime", "server"];
    if (windows)
      execFileSync(
        join(process.env.SystemRoot!, "System32/tar.exe"),
        ["-acf", "package.zip", ...files],
        { cwd },
      );
    else execFileSync("zip", ["-qr", "package.zip", ...files], { cwd });
  };
  const fixture = (name: string, cli: boolean, bad = false) => {
    const contents = cli ? readFileSync(join(cwd, "package.zip")) : Buffer.from("fixture");
    writeFileSync(join(cwd, name), contents);
    const digest = createHash("sha256")
      .update(bad ? "bad" : contents)
      .digest("hex");
    put("SHA256SUMS", digest + "  " + name + "\n");
  };
  const shell = windows
    ? resolve(
        execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
        "../../../bin/bash.exe",
      )
    : "sh";
  put("uname", '#!/bin/sh\necho "$OS_NAME"\n');
  put(
    "curl",
    `#!/bin/sh
set -eu
if [ "$2" = https://tuki.run/install.sh ]; then
  if [ "$SCENARIO" = offline ]; then exit 22; fi
  cat install.sh
  exit
fi
if [ "$SCENARIO" = race ]; then
  mkdir -p "$HOME/.local/bin"
  echo existing > "$HOME/.local/bin/tuki-desktop"
fi
while [ "$1" != "-o" ]; do shift; done
case "$3" in
  https://api.github.com/repos/celium-io/tuki/releases?per_page=10) cp releases "$2" ;;
  https://github.com/celium-io/tuki/releases/download/v${version}/*) cp "$(basename "$3")" "$2" ;;
  *) exit 42 ;;
esac
`,
  );
  put("ditto", '#!/bin/sh\nmkdir -p "$4/Tuki.app" && cp "$3" "$4/Tuki.app/sample"\n');
  if (windows) put("shasum", "#!/bin/sh\nsha256sum\n");
  if (process.platform === "darwin") put("sha256sum", "#!/bin/sh\nshasum -a 256\n");
  if (windows) put("python3", '#!/bin/sh\nexec python "$@"\n');
  archive("");
  for (const [i, system, platform, suffix, output] of [
    [1, "Darwin arm64", "darwin-arm64", "mac-arm64.zip", "Applications/Tuki.app/sample"],
    [2, "Linux x86_64", "linux-x64", "linux-x86_64.AppImage", ".local/bin/tuki-desktop"],
  ] as const) {
    for (const cli of [false, true]) {
      const name = cli ? `Tuki-CLI-${version}-${platform}.zip` : `Tuki-${version}-${suffix}`;
      const home = platform + (cli ? "-cli" : "");
      mkdirSync(join(cwd, home));
      const target = join(cwd, home, cli ? ".local/bin/tuki" : output);
      const run = (scenario = "") =>
        spawnSync(
          shell,
          ["-c", `export PATH="$PWD:$PATH" HOME="$PWD/${home}"; ${commands[i + (cli ? 3 : 0)]}`],
          { cwd, env: { ...process.env, OS_NAME: system, SCENARIO: scenario }, encoding: "utf8" },
        );
      fixture(name, cli, true);
      assert.match(run().stderr, /Checksum mismatch/);
      assert.ok(!existsSync(target));
      fixture(name, cli);
      if (!cli && platform === "linux-x64") {
        assert.equal(run("offline").status, 22);
        const concurrent = run("race");
        assert.notEqual(concurrent.status, 0);
        assert.equal(readFileSync(target, "utf8").trim(), "existing");
        unlinkSync(target);
      }
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(target, "utf8"), "fixture");
      assert.match(run().stderr, /already exists/);
    }
  }
  if (!windows && spawnSync("pwsh", ["-Version"]).status !== 0) return;
  archive(".exe");
  const setup = "Tuki-Setup-" + version + "-x64.exe";
  fixture(setup, false, true);
  const ps = `
$ErrorActionPreference = 'Stop'
$env:LOCALAPPDATA = $env:TEMP = (Get-Location).Path
$env:PROCESSOR_ARCHITECTURE = "AMD64"
$env:PROCESSOR_ARCHITEW6432 = ""
function Invoke-RestMethod { Get-Content releases -Raw | ConvertFrom-Json }
Remove-Item Alias:iwr -ErrorAction Ignore
function iwr($Uri, $OutFile, [switch]$UseBasicParsing) { Copy-Item install.ps1 $OutFile }
function Invoke-WebRequest($Uri, $OutFile, [switch]$UseBasicParsing) {
  Copy-Item -LiteralPath (Split-Path $Uri -Leaf) -Destination $OutFile
}
function Start-Process($FilePath,[switch]$PassThru) {
  Copy-Item -LiteralPath $FilePath -Destination launched
  $process = [PSCustomObject]@{ExitCode=0}
  $process | Add-Member ScriptMethod WaitForExit {}
  $process
}
`;
  const run = (line: string) =>
    spawnSync(
      windows ? "powershell.exe" : "pwsh",
      ["-NoProfile", "-NonInteractive", "-Command", ps + line],
      { cwd, encoding: "utf8" },
    );
  assert.match(run(commands[0]!).stderr, /Checksum mismatch/);
  assert.ok(!existsSync(join(cwd, "launched")));
  fixture(setup, false);
  const sums = join(cwd, "SHA256SUMS");
  const desktopSum = readFileSync(sums, "utf8");
  fixture("Tuki-CLI-" + version + "-win32-x64.zip", true);
  put("SHA256SUMS", desktopSum + readFileSync(sums, "utf8"));
  const result = run(commands[0] + "\n" + commands[3]);
  assert.equal(result.status, 0, result.stderr);
  for (const file of ["launched", "Programs/Tuki CLI/tuki.exe"])
    assert.equal(readFileSync(join(cwd, file), "utf8"), "fixture");
}

runPreview("website", checkWebsite).catch(reportFailure);
