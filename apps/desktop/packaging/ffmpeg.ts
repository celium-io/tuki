import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import desktop from "../package.json" with { type: "json" };

// Update the binary hashes and Chromium DEPS revision together. Check the
// unpacked library before signing, since codesign changes the Mach-O bytes.
const electron = "45.8.2";
const chromium = "156.0.8078.159";
const revision = "9db86ce5b5b454dfc96c435f9f0723012980c37f";
const binaries = {
  win32: ["ffmpeg.dll", "22996d33741bc8eeea2417d739d22b73fe810647303c14b5843196268c8ba4d7"],
  linux: ["libffmpeg.so", "3e3c1777b268e76a7433e778f0a0e9668e468f70368f5efc0f64266d1f1d587c"],
  darwin: [
    "../Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib",
    "987be5c7e8cb6dc3ec4913f1078b85b5b91d04e53ebce392a9c7a01c3c56d028",
  ],
} as const;

assert.equal(
  desktop.devDependencies.electron,
  electron,
  "Review the new FFmpeg source and binaries",
);

export function verifyFFmpeg(resources: string) {
  const mac = process.platform === "darwin";
  const [file, hash] = binaries[mac ? "darwin" : process.platform === "win32" ? "win32" : "linux"];
  const root = mac ? resources : resolve(resources, "..");
  assert.equal(
    createHash("sha256")
      .update(readFileSync(join(root, file)))
      .digest("hex"),
    hash,
    "Expected Electron's alternate FFmpeg without proprietary codecs",
  );
  assert.match(readFileSync(join(root, "LICENSE.electron.txt"), "utf8"), /Electron contributors/);
  const notices = readFileSync(join(root, "LICENSES.chromium.html"), "utf8");
  assert.match(notices, /Version 2.1, February 1999/);
  assert.match(notices, />ffmpeg</i);
}

// Electron applies its own patch series to Chromium's FFmpeg fork.
if (import.meta.main) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "tuki-ffmpeg-"));
  const source = join(temp.path, "ffmpeg");
  mkdirSync(source);
  const upstream = "https://raw.githubusercontent.com/electron/electron/v" + electron;
  const download = (url: string, file: string) =>
    execFileSync("curl", [
      "--fail",
      "--silent",
      "--show-error",
      "--retry",
      "3",
      "--location",
      url,
      "-o",
      file,
    ]);
  const archive = join(temp.path, "source.tar.gz");
  download(
    "https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/" +
      revision +
      ".tar.gz",
    archive,
  );
  execFileSync("tar", ["-xzf", archive, "-C", source]);
  assert.match(
    readFileSync(join(source, "COPYING.LGPLv2.1"), "utf8"),
    /GNU LESSER GENERAL PUBLIC LICENSE/,
  );
  const patches = join(source, "electron-patches");
  mkdirSync(patches);
  const list = join(patches, "series");
  download(upstream + "/patches/ffmpeg/.patches", list);
  const names = readFileSync(list, "utf8").trim().split(/\s+/);
  assert.equal(names.length, 9);
  for (const name of names) {
    assert.match(name, /^[\w-]+\.patch$/);
    const patch = join(patches, name);
    download(upstream + "/patches/ffmpeg/" + name, patch);
    execFileSync("git", ["apply", "--whitespace=nowarn", patch], { cwd: source });
  }
  for (const file of ["all.gn", "ffmpeg.gn"])
    download(upstream + "/build/args/" + file, join(patches, file));
  assert.match(readFileSync(join(patches, "ffmpeg.gn"), "utf8"), /proprietary_codecs\s*=\s*false/);
  writeFileSync(
    join(source, "BUILD-INFO.txt"),
    [
      "Electron v" + electron + ", Chromium " + chromium + ", third_party/ffmpeg " + revision,
      "Electron patches already applied in electron-patches/series order.",
      "For the Chromium build tools and build scripts, follow https://www.electronjs.org/docs/latest/development/build-instructions-gn",
      "Sync Electron v" + electron + " and use the included source for src/third_party/ffmpeg.",
      "From src, set target_cpu to x64 (Windows or Linux) or arm64 (macOS) in the GN args.",
      "gn gen out/FFmpeg --args='import(\"//electron/build/args/ffmpeg.gn\")'",
      "autoninja -C out/FFmpeg ffmpeg",
    ].join("\n"),
  );
  const output = resolve(import.meta.dirname, "../release");
  mkdirSync(output, { recursive: true });
  execFileSync("tar", ["-czf", join(output, "FFmpeg-source.tar.gz"), "-C", temp.path, "ffmpeg"]);
}
