import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { exercise, exe } from "./journey.ts";

test("the extracted CLI works without Electron", { timeout: 120000 }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-unpacked-"));
  const version =
    process.env.TUKI_VERSION ??
    JSON.parse(
      execFileSync("cargo", ["metadata", "--no-deps", "--format-version=1"], {
        encoding: "utf8",
        windowsHide: true,
      }),
    ).packages.find((p: { name: string }) => p.name === "tuki-cli").version;
  const archive = resolve(
    import.meta.dirname,
    "../out",
    `Tuki-CLI-${version}-${process.platform}-${process.arch}.zip`,
  );
  if (process.platform === "win32")
    execFileSync(join(process.env.SystemRoot!, "System32/tar.exe"), ["-xf", archive], {
      cwd: dir.path,
      windowsHide: true,
    });
  else execFileSync("unzip", ["-q", archive], { cwd: dir.path });
  assert.match(readFileSync(join(dir.path, "LICENSE"), "utf8"), /Apache License/);
  assert.match(readFileSync(join(dir.path, "runtime/LICENSE"), "utf8"), /Node.js/);
  assert.match(
    readFileSync(join(dir.path, "runtime/node_modules/npm/LICENSE"), "utf8"),
    /Artistic License/,
  );
  const notices = readFileSync(join(dir.path, "runtime/THIRD-PARTY-NOTICES.txt"), "utf8");
  assert.match(
    notices,
    /\nblake2b_simd 1\.0\.5\nMIT License\n\nCopyright \(c\) 2018 Jack O'Connor\n\nPermission is hereby granted/,
  );
  for (const required of [
    "crates.io/api/v1/crates/option-ext/",
    "@fontsource-variable/inter",
    "pdfjs-dist ",
    "react ",
    "tokio ",
  ])
    assert.ok(notices.includes(required), required);
  assert.doesNotMatch(notices, /FFmpeg-source/);
  assert.doesNotMatch(notices, /^@napi-rs\/canvas[ -]/m);
  await exercise(join(dir.path, exe));
});
