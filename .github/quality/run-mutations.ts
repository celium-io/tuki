// Remove one operation at a time from disposable copies of the real modules.
// A compile error, missing fixture or renamed test must never count as a kill.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir, totalmem } from "node:os";
import { isMainThread } from "node:worker_threads";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { taskTemp } from "./clean.ts";
import { mutationSuites, mutationWorkers, serverFixtures } from "./mutations.ts";
import type { NodeMutation, ClientMutation, RustMutation } from "./mutation-case.ts";
import { localMutations } from "./plan.ts";
import {
  lockMutationTarget,
  mutationEnvironment,
  mutationJobs,
  startMutationWorker,
  resetMutationWorkspaceArtifacts,
  verifyClientMutation,
} from "./mutation-target.ts";

const args = process.argv.slice(2);
const all = mutationSuites.map((s) => s.name);
const selection =
  args.length === 1 && args[0] === "affected"
    ? localMutations().flatMap((shard) => shard.split(" "))
    : args.length
      ? args
      : all;
for (const name of selection) assert.ok(all.includes(name), "Unknown mutation suite " + name);
if (isMainThread) console.log("Mutation suites:", selection.length ? selection.join(", ") : "none");
const cpus = availableParallelism();
const temp = taskTemp();
const {
  primary: requested,
  secondary,
  jobs,
  otherJobs,
} = mutationWorkers(
  selection,
  mutationJobs(
    process.env.CARGO_BUILD_JOBS,
    cpus,
    process.env.CARGO_HOME ?? join(homedir(), ".cargo"),
    temp,
  ),
  cpus,
  totalmem() / 2 ** 30,
);
await using _other = secondary.length
  ? startMutationWorker(import.meta.filename, secondary, otherJobs)
  : null;
if (secondary.length) process.env.CARGO_BUILD_JOBS = String(jobs);

const suites = mutationSuites.filter((s) => requested.includes(s.name));
const rustMutations = suites.flatMap((s) => s.rust ?? []);
const clientMutations = suites
  .flatMap((s) => s.client ?? [])
  .filter((c) => !c.windowsOnly || process.platform === "win32");
const needsCargo = rustMutations.length > 0 || clientMutations.length > 0;

using copy = mkdtempDisposableSync(join(temp, "tuki-mutations-"));
writeFileSync(join(copy.path, "running.json"), JSON.stringify({ pid: process.pid }));

// Console output and test names can quote the expected message even when
// a different assertion fails. Match each message to one TAP error.
function expectedAssertions(lines: string[], messages: string[]) {
  const errors: string[] = [];
  for (const [i, line] of lines.entries()) {
    // doesNotReject can also print the rejected Error under "actual".
    if (line.startsWith("  error: ") && lines[i - 1]?.startsWith("  failureType: "))
      errors.push(line.startsWith("  error: |") ? (lines[i + 1] ?? "") : line);
  }
  if (
    errors.length !== messages.length ||
    lines.filter((line) => line === "  code: 'ERR_ASSERTION'").length !== messages.length
  )
    return false;
  for (const message of messages) {
    const index = errors.findIndex((error) => error.includes(message));
    if (index < 0) return false;
    errors.splice(index, 1);
  }
  return true;
}

// A killed run must not leave source copies inside a package. Link only its dependencies.
function exerciseNodeMutation({
  root,
  file,
  spec,
  name,
  from,
  to,
  message,
  imports = [],
}: NodeMutation) {
  using draft = mkdtempDisposableSync(join(copy.path, "node-"));
  const modules = resolve(root, "node_modules");
  // With administrator rights pnpm writes relative links, which Windows resolves against
  // the wrong folder when they are reached through a junction. Link each real package.
  for (const name of existsSync(modules) ? readdirSync(modules) : [])
    for (const path of name.startsWith("@")
      ? readdirSync(join(modules, name)).map((child) => join(name, child))
      : name.startsWith(".")
        ? []
        : [name]) {
      const link = join(draft.path, "node_modules", path);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(realpathSync(join(modules, path)), link, "junction");
    }
  for (const path of [file, spec, ...imports]) cpSync(join(root, path), join(draft.path, path));
  const source = join(draft.path, file);
  const original = readFileSync(source, "utf8");
  assert.equal(original.split(from).length, 2, "Update mutation target for " + file);
  for (const mutated of [false, true]) {
    if (mutated) writeFileSync(source, original.replace(from, to));
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "--test-name-pattern=^" + name + "$", spec],
      { cwd: draft.path, encoding: "utf8" },
    );
    if (result.error) throw result.error;
    const lines = result.stdout.split(/\r?\n/);
    if (
      result.status !== (mutated ? 1 : 0) ||
      !lines.includes((mutated ? "not ok" : "ok") + " 1 - " + name) ||
      !lines.includes("# tests 1") ||
      !lines.includes(mutated ? "# fail 1" : "# pass 1") ||
      (mutated && !expectedAssertions(lines, [message]))
    ) {
      console.error(result.stdout, result.stderr);
      throw new Error("Expected only the mutation to trip the assertion for " + file);
    }
    console.log((mutated ? "Detected omitted operation in " : "Baseline passed for ") + file);
  }
}

for (const suite of suites) {
  assert.ok(
    suite.node?.length || suite.rust?.length || suite.client?.length,
    "Selected mutation suite has no cases: " + suite.name,
  );
  for (const mutation of suite.node ?? []) exerciseNodeMutation(mutation);
}

const target = resolve(isMainThread ? "target/mutations" : "target/mutations-secondary");
using _targetLock = needsCargo ? lockMutationTarget(target) : null;
if (needsCargo)
  for (const path of [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "apps/cli/Cargo.toml",
    "apps/cli/src",
    "apps/server/Cargo.toml",
    "apps/server/build.rs",
    "apps/server/src",
    "apps/server/tests",
    ...serverFixtures,
    "libs/protocol/Cargo.toml",
    "libs/protocol/src",
  ])
    cpSync(path, join(copy.path, path), {
      recursive: true,
      filter: (source) => resolve(source) !== resolve("apps/server/tests/integration"),
    });

// Workspace binaries embed the disposable manifest directory. Retain only
// third-party compilation artifacts between invocations, never those binaries.
if (needsCargo) resetMutationWorkspaceArtifacts(copy.path, target);

function exercise({ test, label, message, spec }: RustMutation, baseline: boolean) {
  const targetArgs = spec.startsWith("apps/server/tests/") ? ["--test", "websocket"] : ["--lib"];
  const result = spawnSync(
    "cargo",
    ["test", "--locked", "-p", "tuki-server", ...targetArgs, test, "--", "--exact"],
    {
      cwd: copy.path,
      env: mutationEnvironment(target),
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  const expected = baseline ? "ok" : "FAILED";
  if (
    !result.stdout.includes("test " + test + " ... " + expected) ||
    (baseline
      ? result.status !== 0
      : result.status !== 101 ||
        !result.stdout.includes("assertion `left == right` failed") ||
        !result.stdout.includes(message))
  ) {
    console.error(result.stdout, result.stderr);
    throw new Error(label + " did not produce the expected state check");
  }
  console.log(baseline ? label + " baseline passed" : "Detected missing " + label);
}

// Provider and session variants share one pristine WebSocket test per suite.
const baselines = new Set<string>();
for (const mutation of rustMutations) {
  const { file, from, to, test, spec } = mutation;
  const path = join(copy.path, "apps/server/src", file);
  const original = readFileSync(path, "utf8");
  assert.equal(original.split(from).length, 2, "Update mutation target for " + file);
  if (!spec.startsWith("apps/server/tests/") || !baselines.has(test)) exercise(mutation, true);
  baselines.add(test);
  writeFileSync(path, original.replace(from, to));
  exercise(mutation, false);
  writeFileSync(path, original);
}

// Compile the pristine server once per worker. Every baseline still runs
// its own test against that binary, even after Cargo has built a mutant.
const executable = process.platform === "win32" ? "tuki-server.exe" : "tuki-server";
const binary = join(target, "debug", executable);
const pristine = join(copy.path, executable);
const run = promisify(execFile);
function buildServer() {
  return run("cargo", ["build", "--locked", "-p", "tuki-server"], {
    cwd: copy.path,
    env: mutationEnvironment(target),
  });
}

async function runClientMutation({
  file,
  from,
  to,
  spec,
  pattern,
  messages,
  isolateBaseline,
}: ClientMutation) {
  const path = join(copy.path, "apps/server/src", file);
  const original = readFileSync(path, "utf8");
  assert.equal(original.split(from).length, 2, "Update mutation target for " + file);
  writeFileSync(path, original.replace(from, to));
  await verifyClientMutation(
    buildServer,
    (baseline) => {
      const env = {
        ...mutationEnvironment(target),
        TUKI_SERVER_BIN: baseline ? pristine : binary,
      };
      const result = spawnSync(
        process.execPath,
        ["--test", "--test-reporter=tap", "--test-name-pattern=" + pattern, spec],
        { env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
      );
      if (result.error) throw result.error;
      const lines = result.stdout.split(/\r?\n/);
      if (
        result.status !== (baseline ? 0 : 1) ||
        !lines.includes("# tests " + messages.length) ||
        !lines.includes("# pass " + (baseline ? messages.length : 0)) ||
        !lines.includes("# fail " + (baseline ? 0 : messages.length)) ||
        (!baseline && !expectedAssertions(lines, messages))
      ) {
        console.error(result.stdout, result.stderr);
        throw new Error(file + " did not produce the expected client assertions");
      }
      console.log((baseline ? "Baseline passed for " : "Detected omitted operation in ") + file);
    },
    isolateBaseline,
  );
  writeFileSync(path, original);
}

if (clientMutations.length) {
  await buildServer();
  cpSync(binary, pristine);
  for (const mutation of clientMutations) await runClientMutation(mutation);
}
