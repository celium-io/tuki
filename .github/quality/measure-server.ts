// Run workspace tests against the same instrumented executable as the Rust
// tests. Otherwise most of the persistence and multi-viewer code is missed.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";

const target = process.env.CARGO_LLVM_COV_TARGET_DIR ?? resolve("target/llvm-cov-target");
const env = { ...process.env, CARGO_LLVM_COV_TARGET_DIR: target };
const cargo = (...args: string[]) =>
  execFileSync("cargo", ["llvm-cov", ...args], { env, stdio: "inherit" });
mkdirSync("coverage", { recursive: true });
for (const file of ["coverage/node.lcov", "coverage/rust.json"]) rmSync(file, { force: true });
cargo("clean", "--workspace");
cargo("--workspace", "--locked", "--no-report", "--", "--skip", "export_bindings");
const environment = execFileSync("cargo", ["llvm-cov", "show-env"], { env, encoding: "utf8" });
// show-env quotes values for sh, for example LLVM_PROFILE_FILE='C:\target\%p.profraw'.
// Passing the quotes through makes every instrumented server fail to write its profile.
const quoted = environment.match(/^LLVM_PROFILE_FILE=(.+)$/m)?.[1]?.trim();
const profile =
  quoted?.startsWith("'") && quoted.endsWith("'")
    ? quoted.slice(1, -1).replaceAll("'\\''", "'")
    : quoted;
if (!profile) throw new Error("cargo llvm-cov did not provide a profile path");
const executable = process.platform === "win32" ? "tuki-server.exe" : "tuki-server";
// Keep four workers on small runners. On larger machines leave two CPUs
// for the instrumented servers and bound the number of simultaneous hosts.
const workers = Math.min(8, Math.max(4, availableParallelism() - 2));
console.log("Node coverage workers:", workers);
execFileSync(
  process.execPath,
  [
    "--test",
    "--test-timeout=120000",
    "--test-concurrency=" + workers,
    "--experimental-test-coverage",
    "--test-coverage-include-all",
    "--test-coverage-include=../../libs/client/**/*.ts",
    "--test-coverage-include=src/**/*.ts",
    "--test-coverage-include=../web/host.ts",
    "--test-coverage-include=../web/start.ts",
    "--test-coverage-exclude=**/*.d.ts",
    "--test-coverage-exclude=**/*.test.ts",
    "--test-coverage-exclude=../web/*.test.ts",
    // Node resolves globs against apps/desktop. ** does not cross a parent directory.
    "--test-coverage-exclude=../../libs/client/**/*.d.ts",
    "--test-coverage-exclude=../../libs/client/**/*.test.ts",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=lcov",
    "--test-reporter-destination=../../coverage/node.lcov",
    "tests/*.test.ts",
    "src/**/*.test.ts",
    "../web/host.test.ts",
    "../web/tests/*.test.ts",
    "../cli/tests/host.test.ts",
    "../../libs/client/src/**/*.test.ts",
    "../server/tests/integration/*/*.test.ts",
    "../web/tests/integration/*.test.ts",
    "../mobile/tests/integration/*.test.ts",
    "../../libs/testing/*.test.ts",
    "../../e2e/fixtures/*.test.ts",
    "../../.github/quality/public-tree.test.ts",
    "../../.github/quality/provider-terms.test.ts",
    "../../.github/quality/repository/*.test.ts",
    "../../.github/quality/coverage-report.test.ts",
  ],
  {
    cwd: "apps/desktop",
    stdio: "inherit",
    env: {
      ...env,
      CARGO_TARGET_DIR: target,
      TUKI_SERVER_BIN: join(target, "debug", executable),
      LLVM_PROFILE_FILE: profile,
    },
  },
);
cargo(
  "report",
  "--json",
  "--summary-only",
  "--output-path",
  "coverage/rust.json",
  "--ignore-filename-regex",
  String.raw`[/\\]tests[/\\]|[/\\]tests\.rs$`,
);
