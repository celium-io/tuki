import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mutationEnvironment, resetMutationWorkspaceArtifacts } from "./mutation-target.ts";

function exercise(reset: (cwd: string, target: string) => void) {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "mutation-cache-"));
  const root = realpathSync(fixture.path);
  const first = join(root, "first");
  const second = join(root, "second");
  const target = join(root, "artifacts");
  const shared = join(root, "shared");
  mkdirSync(join(first, ".cargo"), { recursive: true });
  writeFileSync(
    join(first, ".cargo", "config.toml"),
    "[build]\nbuild-dir = " + JSON.stringify(shared),
  );
  writeFileSync(
    join(first, "Cargo.toml"),
    '[workspace]\nresolver="3"\nmembers=["server","protocol","cli","dependency"]\n',
  );
  cpSync(new URL("../../rust-toolchain.toml", import.meta.url), join(first, "rust-toolchain.toml"));
  for (const [folder, name, source, dependencies] of [
    ["dependency", "cached-dependency", "pub fn value() -> u8 { 7 }", ""],
    [
      "protocol",
      "tuki-protocol",
      'pub fn location() -> &\'static str { env!("CARGO_MANIFEST_DIR") }',
      "",
    ],
    [
      "server",
      "tuki-server",
      'fn main() { println!("{}|{}|{}", env!("CARGO_MANIFEST_DIR"), tuki_protocol::location(), cached_dependency::value()); }',
      'tuki-protocol={path="../protocol"}\ncached-dependency={path="../dependency"}',
    ],
    ["cli", "tuki-cli", 'fn main() { println!("{}", env!("CARGO_MANIFEST_DIR")); }', ""],
  ]) {
    const root = join(first, folder!);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "Cargo.toml"),
      `[package]\nname="${name}"\nversion="0.1.0"\nedition="2024"\n[dependencies]\n${dependencies}\n`,
    );
    writeFileSync(
      join(root, "src", folder === "server" || folder === "cli" ? "main.rs" : "lib.rs"),
      source!,
    );
  }
  const cargo = (cwd: string, ...args: string[]) =>
    execFileSync("cargo", args, {
      cwd,
      env: {
        ...mutationEnvironment(target, { ...process.env, CARGO_BUILD_BUILD_DIR: shared }),
        CARGO_PROFILE_DEV_DEBUG: "0",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  cargo(first, "generate-lockfile", "--offline");
  cpSync(first, second, { recursive: true });
  const build = (cwd: string) =>
    cargo(cwd, "build", "--offline", "--locked", "--workspace", "--message-format=json")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            reason: string;
            fresh?: boolean;
            target?: { name: string };
            executable?: string;
          },
      )
      .filter((message) => message.reason === "compiler-artifact");
  build(first);
  assert.equal(existsSync(shared), false, "Keep intermediate artifacts inside the locked target");
  rmSync(first, { recursive: true });
  reset(second, target);
  assert.equal(existsSync(shared), false, "Keep cleanup inside the locked target");
  const artifacts = build(second);
  assert.equal(
    artifacts.find((a) => a.target?.name === "cached_dependency")?.fresh,
    true,
    "Retain dependency compilation",
  );
  for (const [name, expected] of [
    ["tuki-server", [join(second, "server"), join(second, "protocol"), "7"].join("|")],
    ["tuki-cli", join(second, "cli")],
  ]) {
    const executable = artifacts.find((a) => a.target?.name === name)?.executable;
    assert.ok(executable, "Missing executable " + name);
    assert.equal(
      execFileSync(executable, { encoding: "utf8" }).trim(),
      expected,
      "Executable must use the current disposable workspace",
    );
  }
}

test("mutation cache retains dependencies and rebuilds every owned package for the new workspace", () =>
  exercise(resetMutationWorkspaceArtifacts));

test("the cache regression detects omitted workspace cleanup", () => {
  assert.throws(() => exercise(() => {}), /Executable must use the current disposable workspace/);
});
