import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempDisposableSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";

const desktop = "apps/desktop/package.json";
const media = "apps/desktop/packaging/ffmpeg.ts";
const server = "apps/server/src/browser/chromium.rs";
const read = (file: string) => readFileSync(file, "utf8");
const digest = (data: Buffer) => createHash("sha256").update(data);

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw Error(url + ": " + response.status);
  return response;
}

export function newer(candidate: string, current: string) {
  const parts = current.split(".");
  const next = candidate.split(".");
  assert.equal(parts.length, next.length);
  for (const n of [...parts, ...next]) assert.match(n, /^(0|[1-9]\d{0,8})$/);
  return candidate.localeCompare(current, "en", { numeric: true }) > 0;
}

function pin(source: string, pattern: RegExp) {
  const value = source.match(pattern)?.[1];
  assert.ok(value, "Missing pin " + pattern.source);
  return value;
}

export function desktopPin(manifest: string, source: string) {
  const current = pin(manifest, /"electron": "([\d.]+)"/);
  assert.equal(
    pin(source, /const electron = "([\d.]+)"/),
    current,
    "Review the matching FFmpeg pins",
  );
  return current;
}

export function verifyElectronArchive(file: string, zip: Buffer, sums: string) {
  const checksum = digest(zip).digest("hex");
  assert.ok(
    sums.split(/\r?\n/).some((line) => line.replace(/\s+\*?/, " ") === checksum + " " + file),
    file,
  );
}

export function shellDigest(bytes: Buffer, metadata: string | null) {
  assert.ok(bytes.length && bytes.length <= 160 * 1024 * 1024);
  const md5 = createHash("md5").update(bytes).digest("base64");
  assert.ok(
    metadata?.split(/,\s*/).includes("md5=" + md5),
    "Archive does not match storage metadata",
  );
  return digest(bytes).digest("base64url");
}

async function electronUpdate() {
  const manifest = read(desktop);
  let source = read(media);
  const current = desktopPin(manifest, source);
  const releases: { version: string; chrome: string }[] = await (
    await download("https://releases.electronjs.org/releases.json")
  ).json();
  const latest = releases
    .filter((r) => /^\d+\.\d+\.\d+$/.test(r.version))
    .sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }))[0];
  assert.ok(latest);
  const { version, chrome } = latest;
  if (!newer(version, current)) return;
  assert.match(chrome, /^\d+\.\d+\.\d+\.\d+$/);
  const deps = await (
    await download(
      "https://chromium.googlesource.com/chromium/src/+/refs/tags/" + chrome + "/DEPS?format=TEXT",
    )
  ).text();
  const revision = pin(
    Buffer.from(deps, "base64").toString(),
    /'ffmpeg_revision': '([a-f0-9]{40})'/,
  );
  source = source
    .replace(current, version)
    .replace(pin(source, /const chromium = "([\d.]+)"/), chrome)
    .replace(pin(source, /const revision = "([a-f0-9]{40})"/), revision);
  const base = "https://github.com/electron/electron/releases/download/v" + version + "/";
  const sums = await (await download(base + "SHASUMS256.txt")).text();
  for (const [platform, lib] of [
    ["win32-x64", "ffmpeg.dll"],
    ["linux-x64", "libffmpeg.so"],
    ["darwin-arm64", "libffmpeg.dylib"],
  ] as const) {
    const file = "ffmpeg-v" + version + "-" + platform + ".zip";
    const zip = Buffer.from(await (await download(base + file)).arrayBuffer());
    verifyElectronArchive(file, zip, sums);
    using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-browser-"));
    const archive = join(dir.path, file);
    writeFileSync(archive, zip);
    const bytes =
      process.platform === "win32"
        ? execFileSync("tar", ["-xOf", archive, lib], {
            maxBuffer: 32 * 1024 * 1024,
          })
        : execFileSync("unzip", ["-p", archive, lib], {
            maxBuffer: 32 * 1024 * 1024,
          });
    assert.ok(bytes.length);
    const old = pin(source, new RegExp(lib.replace(".", "\\.") + '",\\s*"([a-f0-9]{64})"'));
    source = source.replace(old, digest(bytes).digest("hex"));
  }
  console.log("Electron", current, "->", version, "Chromium", chrome);
  return {
    manifest: manifest.replace('"electron": "' + current + '"', '"electron": "' + version + '"'),
    source,
  };
}

async function shellUpdate() {
  let source = read(server);
  const current = pin(source, /const VERSION: &str = "([\d.]+)"/);
  const { channels } = await (
    await download(
      "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json",
    )
  ).json();
  const version: string = channels.Stable.version;
  if (!newer(version, current)) return;
  const platforms = [...source.matchAll(/=> \("([\w-]+)", "([\w-]{43})"\)/g)];
  assert.equal(platforms.length, 6);
  for (const [, platform, old] of platforms) {
    const response = await download(
      "https://storage.googleapis.com/chrome-for-testing-public/" +
        version +
        "/" +
        platform +
        "/chrome-headless-shell-" +
        platform +
        ".zip",
    );
    const bytes = Buffer.from(await response.arrayBuffer());
    source = source.replace(old!, shellDigest(bytes, response.headers.get("x-goog-hash")));
  }
  console.log("Chrome for Testing", current, "->", version);
  return source.replace(current, version);
}

if (import.meta.main) {
  const electron = await electronUpdate();
  const shell = await shellUpdate();
  if (electron) {
    writeFileSync(desktop, electron.manifest);
    writeFileSync(media, electron.source);
  }
  if (shell) writeFileSync(server, shell);
  if (!electron && !shell) console.log("Browser pins are current.");
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, "changed=" + Boolean(electron || shell) + "\n");
}
