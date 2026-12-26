import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { exercise, exe } from "./journey.ts";

test("the extracted CLI works without Electron", { timeout: 120000 }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-unpacked-"));
  const version =
    process.env.TUKI_VERSION ??
    JSON.parse(
      execFileSync("cargo", ["metadata", "--no-deps", "--format-version=1"], { encoding: "utf8" }),
    ).packages.find((p: { name: string }) => p.name === "tuki-cli").version;
  const archive = resolve(
    import.meta.dirname,
    "../out",
    `Tuki-CLI-${version}-${process.platform}-${process.arch}.zip`,
  );
  if (process.platform === "win32")
    execFileSync(join(process.env.SystemRoot!, "System32/tar.exe"), ["-xf", archive], {
      cwd: dir.path,
    });
  else execFileSync("unzip", ["-q", archive], { cwd: dir.path });
  await exercise(join(dir.path, exe));
});
