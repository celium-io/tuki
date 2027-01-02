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
    const subtitle =
      "Tuki brings your coding harnesses into one unified agentic development environment. Instead of being the bottleneck, you maximize the potential of your AI agents.";
    assert.equal(await page.locator(".intro").innerText(), subtitle);
    assert.equal(await page.locator('meta[name="description"]').getAttribute("content"), subtitle);
    const img = page.locator("main picture img");
    const alt = (await img.getAttribute("alt")) ?? "";
    assert.match(alt, /Four pinned bookmarks/);
    assert.match(alt, /Setup B gains 18 km\/h/);
    await checkWorkspace(img, "/apex.", true);
    assert.equal(
      await img.evaluate((el: HTMLImageElement) => el.naturalWidth),
      width < 640 ? 618 : 1160,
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
    assert.equal(await page.locator("#downloads, .command, details").count(), 0);
    assert.equal(
      await page.locator("nav").getByRole("link", { name: "Download Tuki" }).getAttribute("href"),
      "/downloads",
    );
    const other = page.getByRole("link", { name: "Other platforms" });
    assert.equal(await other.getAttribute("href"), "/downloads");
    const bookmarks = page.getByRole("link", { name: "Bookmarks" });
    assert.ok(await bookmarks.isVisible());
    assert.equal(await bookmarks.getAttribute("href"), "https://docs.tuki.run/guides/bookmarks");
    await checkDeviceLinks(page.locator("main"), "https://docs.tuki.run");
    const box = await img.boundingBox();
    assert.ok(box && box.width >= Math.min(width * 0.8, 1000));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await other.click();
    await page.getByRole("heading", { name: "Download Tuki", exact: true }).waitFor();
    assert.equal(await page.getByRole("radio").count(), 0);
    assert.equal(await page.locator(".platform svg:visible").count(), 2);
    await page.locator("#linux img").evaluate((el: HTMLImageElement) => el.decode());
    assert.ok(await page.getByRole("link", { name: "Tux by Larry Ewing" }).isVisible());
    for (const headless of [true, false]) {
      await page.getByRole("checkbox").setChecked(headless);
      assert.equal(await page.locator(".command:visible").count(), 3);
      assert.equal(await page.locator(".package .primary:visible").count(), 3);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 1440) {
        const heights = await page
          .locator(".files a:visible")
          .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
        assert.ok(
          Math.max(...heights) - Math.min(...heights) < 4,
          "Keep the download buttons on one line",
        );
        assert.ok(
          await page
            .locator(".package")
            .last()
            .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
        );
      }
    }
    await page.goto(origin);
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
  const retina = await browser.newPage({ deviceScaleFactor: 2 });
  for (const [width, expected] of [
    [390, 1030],
    [1440, 2060],
  ] as const) {
    await retina.setViewportSize({ width, height: 940 });
    await retina.goto(origin);
    const image = retina.locator("picture img");
    await checkWorkspace(image, "/apex.", true);
    assert.equal(await image.evaluate((el: HTMLImageElement) => el.naturalWidth), expected);
    if (width === 1440) {
      const frame = retina.locator(".workspace iframe");
      await frame.waitFor();
      const box = await image.boundingBox();
      const chart = await frame.boundingBox();
      assert.ok(box && chart);
      const scale = box.width / 1030;
      assert.deepEqual(
        [chart.x - box.x, chart.y - box.y, chart.width, chart.height].map((value) =>
          Math.round(value / scale),
        ),
        [277, 222, 726, 380],
      );
    }
  }
  await retina.close();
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
    body: "Desktop includes the Tuki CLI.",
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
    ["Android", "Download Tuki", deb],
    ["iPad", "Download Tuki", deb],
    ["unknown", "Download Tuki", deb],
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
    const primary = page.locator(".choices").getByRole("link", { name: expected });
    assert.equal(await primary.getAttribute("href"), "/downloads");
    const target = page.waitForRequest(releases + "/download/**");
    if (file === deb) {
      await primary.click();
      await page.getByRole("link", { name: /\.deb/ }).click();
    } else await primary.click();
    assert.equal((await target).url(), releases + "/download/v" + version + "/" + file);
    assert.equal(requests, 1);
    if (file !== deb) await page.getByRole("link", { name: "Other platforms" }).click();
    await page.locator(".command button:visible").first().waitFor();
    const rows = await page.locator(".package h2").allInnerTexts();
    assert.equal(rows[0], file === deb ? "Windows" : platform);
    assert.deepEqual(rows.sort(), ["Linux", "Windows", "macOS"]);
    assert.equal(await page.locator(".detected").count(), file === deb ? 0 : 1);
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
      for (const isCli of [false, true]) {
        await page.getByRole("checkbox").setChecked(isCli);
        for (const [i, id] of ["windows", "mac", "linux"].entries()) {
          assert.equal(await page.locator("[data-platform=deb]").isVisible(), !isCli);
          const row = page.locator("#" + id);
          const download = page.waitForRequest(releases + "/download/**");
          await row.locator(".primary:visible").first().click();
          assert.equal(
            (await download).url(),
            releases + "/download/v" + version + "/" + (isCli ? cli[i] : [windows, mac, linux][i]),
          );
          await row.getByRole("button").click();
          const line = await page.locator("body").getAttribute("data-copied");
          assert.equal(line, await row.locator("code:visible").innerText());
          const script = isCli ? "headless" : "install";
          assert.equal(
            line,
            id === "windows"
              ? `irm https://tuki.run/${script}.ps1 | iex`
              : `curl -fsSL https://tuki.run/${script}.sh | sh`,
          );
          assert.match(
            (await row.locator(".script a").first().getAttribute("href")) ?? "",
            /\/blob\/(main|[0-9a-f]{40})\/apps\/website\/public\/install\.(ps1|sh)$/,
          );
          if (isCli)
            assert.equal(
              await row.getByRole("link", { name: "Headless script" }).getAttribute("href"),
              id === "windows" ? "/headless.ps1" : "/headless.sh",
            );
          commands.push(line!);
        }
      }
    }
    await page.close();
  }

  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(origin + "/downloads");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await page.locator("#windows .command button:visible").click();
  assert.equal(
    await page.evaluate(() => window.getSelection()?.toString()),
    await page.locator("#windows code:visible").innerText(),
  );
  for (const reply of [
    { status: 403 },
    { json: [{ ...nightly, immutable: false }] },
    { json: [{ ...nightly, assets: assets.slice(0, -1) }] },
    { json: [{ ...nightly, assets: assets.slice(1) }] },
  ]) {
    await page.route(api, (route) => route.fulfill(reply));
    await page.goto(origin + "/downloads");
    await page.locator("#windows .primary:visible").click();
    assert.equal(
      await page.getByRole("status").first().getByRole("link").getAttribute("href"),
      releases,
    );
    await page.unroute(api);
  }
  await page.route(api, (route) => route.fulfill({ json: [{ ...nightly, body: null }] }));
  await page.route(releases + "/download/**", (route) => route.fulfill({ status: 204 }));
  await page.locator("#windows .primary:visible").click();
  await page
    .getByRole("status")
    .filter({ hasText: /earlier nightly/ })
    .waitFor();
  await page.close();
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(origin);
  assert.ok(await plain.locator("picture img").isVisible());
  await plain.locator(".primary").click();
  assert.equal(await plain.locator(".package:visible").count(), 3);
  await plain.getByRole("checkbox").check();
  assert.equal(await plain.locator("button:visible").count(), 0);
  assert.equal(await plain.locator("#mac code.cli:visible").innerText(), commands[4]);
  assert.equal(await plain.locator("#mac .primary:visible").getAttribute("href"), releases);
  await plain.close();
  for (const path of ["install.ps1", "install.sh", "headless.ps1", "headless.sh"]) {
    const response = await fetch(origin + "/" + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-cache");
    assert.equal(await response.text(), readFileSync(resolve("apps/website/dist", path), "utf8"));
  }
  checkInstallers(commands, version);
}

// Exercise the published commands in disposable homes. Only downloads, platform
// detection, macOS extraction and Windows Setup are simulated.
function checkInstallers(commands: string[], version: string) {
  using tmp = mkdtempDisposableSync(join(taskTemp(), "site installer "));
  const cwd = tmp.path;
  const put = (name: string, text: string) => writeFileSync(join(cwd, name), text, { mode: 0o755 });
  const release = {
    body: "Desktop includes the Tuki CLI.",
    immutable: true,
    draft: false,
    prerelease: true,
    tag_name: "v" + version,
  };
  put(
    "releases",
    JSON.stringify([
      { ...release, immutable: false, tag_name: "v9.0.0-nightly.20260101.1" },
      release,
    ]),
  );
  for (const name of ["install.ps1", "install.sh", "headless.sh", "headless.ps1"])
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
    : "bash";
  put("uname", '#!/bin/sh\necho "$OS_NAME"\n');
  put(
    "curl",
    `#!/bin/sh
set -eu
if [ "$2" = https://tuki.run/install.sh ] || [ "$2" = https://tuki.run/headless.sh ]; then
  if [ "$SCENARIO" = offline ]; then exit 22; fi
  if [ "$SCENARIO" = partial ]; then sed '$d' install.sh; exit 22; fi
  cat "$(basename "$2")"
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
  put(
    "ditto",
    '#!/bin/sh\nmkdir -p "$4/Tuki.app/Contents/Resources/bin" && cp "$3" "$4/Tuki.app/Contents/Resources/bin/tuki" && chmod +x "$4/Tuki.app/Contents/Resources/bin/tuki"\n',
  );
  if (windows) put("shasum", "#!/bin/sh\nsha256sum\n");
  if (process.platform === "darwin") put("sha256sum", "#!/bin/sh\nshasum -a 256\n");
  if (windows) put("python3", '#!/bin/sh\nexec python "$@"\n');
  archive("");
  for (const [i, system, platform, suffix, output] of [
    [
      1,
      "Darwin arm64",
      "darwin-arm64",
      "mac-arm64.zip",
      "Applications/Tuki.app/Contents/Resources/bin/tuki",
    ],
    [2, "Linux x86_64", "linux-x64", "linux-x86_64.AppImage", ".local/bin/tuki-desktop"],
  ] as const) {
    for (const cli of [false, true]) {
      const name = cli ? `Tuki-CLI-${version}-${platform}.zip` : `Tuki-${version}-${suffix}`;
      const home = platform + (cli ? "-cli" : "");
      mkdirSync(join(cwd, home));
      const target = join(cwd, home, cli ? ".local/bin/tuki" : output);
      const run = (scenario = "", line = commands[i + (cli ? 3 : 0)]) =>
        spawnSync(
          shell,
          ["-c", `set -o pipefail; export PATH="$PWD:$PATH" HOME="$PWD/${home}"; ${line}`],
          { cwd, env: { ...process.env, OS_NAME: system, SCENARIO: scenario }, encoding: "utf8" },
        );
      fixture(name, cli, true);
      assert.match(run().stderr, /Checksum mismatch/);
      assert.ok(!existsSync(target));
      fixture(name, cli);
      if (!cli && platform === "linux-x64") {
        assert.equal(run("offline").status, 22);
        assert.notEqual(run("partial").status, 0);
        assert.ok(!existsSync(target));
        const concurrent = run("race");
        assert.notEqual(concurrent.status, 0);
        assert.equal(readFileSync(target, "utf8").trim(), "existing");
        unlinkSync(target);
        const releases = readFileSync(join(cwd, "releases"), "utf8");
        put("releases", JSON.stringify([{ ...release, body: null }]));
        const legacy = run();
        assert.equal(legacy.status, 0, legacy.stderr);
        assert.match(legacy.stdout, /separate CLI/);
        assert.ok(!existsSync(join(cwd, home, ".local/bin/tuki")));
        unlinkSync(target);
        put("releases", releases);
      }
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(target, "utf8"), "fixture");
      assert.ok(existsSync(join(cwd, home, ".local/bin/tuki")), home);
      if (cli) {
        for (const flag of ["--headless", "--cli"]) {
          assert.match(run("", "sh install.sh " + flag).stderr, /already exists/);
        }
      } else if (platform === "linux-x64") {
        writeFileSync(target, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
        assert.equal(
          run("", '"$HOME/.local/bin/tuki" doctor "two words"').stdout.trim(),
          "--cli\ndoctor\ntwo words",
        );
      }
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
function Invoke-RestMethod($Uri) {
  if ($Uri -like 'https://tuki.run/*') { return Get-Content -LiteralPath (Split-Path $Uri -Leaf) -Raw }
  Get-Content releases -Raw | ConvertFrom-Json
}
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
  assert.match(result.stdout, /resources\\bin/);
  for (const flag of ["-Headless", "-Cli"])
    assert.match(run("& ./install.ps1 " + flag).stderr, /already exists/);
  for (const file of ["launched", "Programs/Tuki CLI/tuki.exe"])
    assert.equal(readFileSync(join(cwd, file), "utf8"), "fixture");
}

runPreview("website", checkWebsite).catch(reportFailure);
