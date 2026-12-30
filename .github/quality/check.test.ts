import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCommands, checkRuntime, runChecks, seedChecks } from "./check.ts";
import { taskTemp } from "./clean.ts";
import { plan } from "./plan.ts";
import { isParentMoonSetting } from "./repository/config.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

test("Moon resumes a failed graph across commits and invalidates changed inputs", (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "resume-"));
  using temp = mkdtempDisposableSync(join(tmpdir(), "resume-temp-"));
  const file = (name: string) => join(dir.path, name);
  const write = (name: string, value: string) => writeFileSync(file(name), value);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir.path, stdio: "pipe" });
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
  };
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  mkdirSync(file(".moon/tasks"), { recursive: true });
  write(".gitignore", ".moon/cache/\ncalls\noutput\n");
  write(
    ".moon/workspace.yml",
    'projects: {sources: {testing: ".", root: "tools"}}\nvcs: {defaultBranch: main}',
  );
  mkdirSync(file("tools"));
  write(
    "tools/moon.yml",
    `layer: tool
tasks:
  test-repository:
    deps: ["testing:verify"]
  test-quality:
    deps: ["testing:verify"]
  licenses-js:
    deps: ["testing:verify"]
  licenses-rust:
    deps: ["testing:verify"]
`,
  );
  copyFileSync(
    new URL("../../.moon/tasks/quality.yml", import.meta.url),
    file(".moon/tasks/quality.yml"),
  );
  write(
    "moon.yml",
    `layer: tool
tasks:
  test-resume:
    command: node check.cjs unit
    inputs: ["@group(unit-runtime)", "check.cjs", "fixture"]
  build:
    command: node check.cjs build
    inputs: [check.cjs, source]
    outputs: [output]
  dependent:
    command: node check.cjs dependent
    inputs: [check.cjs]
    deps: ["~:build"]
  verify:
    deps: ["~:test-resume", "~:dependent"]
    options: {runDepsInParallel: false, cache: false}
`,
  );
  write(
    "check.cjs",
    `const fs = require("node:fs");
const task = process.argv[2];
fs.appendFileSync("calls", task + "\\n");
if (task === "build") {
  const value = fs.readFileSync("source", "utf8");
  if (value === "bad" || process.env.FAIL_BUILD) throw Error("bad source");
  fs.writeFileSync("output", value);
}
if (task === "dependent") fs.accessSync("output");`,
  );
  write("fixture", "one");
  write("source", "bad");
  write("pnpm-lock.yaml", "one");
  commit();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !isParentMoonSetting(key)),
  );
  delete env.FAIL_BUILD;
  delete env.TUKI_CHECK_RUNTIME;
  delete env.TUKI_CHECK_SEED;
  delete env.CI;
  env.TUKI_TASK_TEMP_BASE = temp.path;
  let cwd = dir.path;
  let driver = false;
  function verify(status = 0, ...args: string[]) {
    const start = performance.now();
    const calls = join(cwd, "calls");
    writeFileSync(calls, "");
    const result = spawnSync(
      driver ? process.execPath : "moon",
      driver
        ? [fileURLToPath(new URL("./check.ts", import.meta.url)), "affected", ...args]
        : ["run", "testing:verify", ...args],
      {
        cwd,
        env: { ...env, MOON_CONCURRENCY: "1" },
        encoding: "utf8",
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr);
    if (status) assert.match(result.stdout + result.stderr, /bad source/);
    const executed = readFileSync(calls, "utf8").split("\n").filter(Boolean);
    t.diagnostic(
      `${Math.round(performance.now() - start)} ms, ran ${executed.length}: ${executed.join(", ")}`,
    );
    return executed;
  }
  const all = ["unit", "build", "dependent"];
  assert.deepEqual(verify(1), ["unit", "build"]);
  assert.deepEqual(verify(1), ["build"]);
  write("source", "fixed");
  commit();
  assert.deepEqual(verify(), ["build", "dependent"]);
  assert.deepEqual(verify(), []);
  unlinkSync(file("output"));
  verify();
  assert.equal(readFileSync(file("output"), "utf8"), "fixed");
  write("source", "new");
  assert.deepEqual(verify(), ["build", "dependent"]);
  for (const name of ["fixture", "pnpm-lock.yaml", "tsconfig.base.json"]) {
    write(name, "{}");
    assert.deepEqual(verify(), ["unit"], name);
  }
  env.TUKI_CHECK_RUNTIME = "different-runtime";
  assert.deepEqual(verify(), all);
  assert.deepEqual(verify(0, "--force"), all);
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  // Mirror the workflow: a forced main run seeds only the outputs directory.
  env.CI = "true";
  env.MOON_FORCE = "true";
  assert.deepEqual(verify(), all);
  using runner = mkdtempDisposableSync(join(tmpdir(), "ci-runner-"));
  write("README.md", "unrelated");
  commit();
  git("worktree", "add", "--detach", "-q", runner.path, "HEAD");
  cwd = runner.path;
  const outputs = ".moon/cache/outputs";
  cpSync(file(outputs), join(cwd, outputs), { recursive: true });
  env.MOON_FORCE = "false";
  assert.deepEqual(verify(), [], "A clean PR runner restores the main archives");
  assert.equal(readFileSync(join(cwd, "output"), "utf8"), "new");
  writeFileSync(join(cwd, "source"), "bad");
  assert.deepEqual(verify(1), ["build"]);
  writeFileSync(join(cwd, "source"), "repaired");
  assert.deepEqual(verify(), ["build", "dependent"]);
  assert.equal(readFileSync(join(cwd, "output"), "utf8"), "repaired");
  cwd = dir.path;
  delete env.CI;
  delete env.MOON_FORCE;
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("README.md", "updated");
  commit();
  driver = true;
  assert.deepEqual(verify(), all);
  env.FAIL_BUILD = "1";
  assert.deepEqual(verify(1, "--force"), ["unit", "build"]);
  delete env.FAIL_BUILD;
  assert.deepEqual(verify(), ["build", "dependent"]);
  using sibling = mkdtempDisposableSync(join(tmpdir(), "linked-"));
  assert.throws(() => seedChecks(dir.path, dir.path), /linked worktree/);
  git("worktree", "add", "--detach", "-q", sibling.path, "HEAD");
  cwd = sibling.path;
  const state = ".moon/cache/states/testing/test-resume/lastRun.json";
  const record = readFileSync(file(state), "utf8");
  const passed = JSON.parse(record);
  for (const invalid of [
    "{",
    JSON.stringify({ ...passed, exitCode: 1 }),
    JSON.stringify({ ...passed, target: "testing:build" }),
  ]) {
    write(state, invalid);
    assert.equal(seedChecks(dir.path, cwd), 0);
  }
  write(state, record);
  const archive = ".moon/cache/outputs/" + passed.hash + ".tar.gz";
  const original = readFileSync(file(archive));
  unlinkSync(file(archive));
  assert.equal(seedChecks(dir.path, cwd), 0);
  execFileSync("tar", ["-czf", archive, "output"], { cwd: dir.path });
  assert.equal(seedChecks(dir.path, cwd), 0);
  const wrong = "other .moon/cache/states/testing/test-resume";
  mkdirSync(file(wrong), { recursive: true });
  const logs = ["stdout", "stderr"].map((name) => wrong + "/" + name + ".log");
  for (const log of logs) write(log, "");
  execFileSync("tar", ["-czf", archive, ...logs], { cwd: dir.path });
  assert.equal(seedChecks(dir.path, cwd), 0, "A matching suffix is not an exact log path");
  writeFileSync(file(archive), original);
  env.TUKI_CHECK_SEED = dir.path;
  assert.deepEqual(verify(), ["build", "dependent"]);
  assert.equal(checkRuntime(false, cwd), checkRuntime(false, dir.path));
  driver = false;
  env.TUKI_CHECK_RUNTIME = checkRuntime(false, cwd);
  writeFileSync(join(cwd, "fixture"), "different");
  assert.deepEqual(verify(), ["unit"]);
});

test("linked checkouts can seed tooling checks without importing Rust or integration results", () => {
  using source = mkdtempDisposableSync(join(tmpdir(), "static-source-"));
  using other = mkdtempDisposableSync(join(tmpdir(), "static-other-"));
  const cwd = source.path;
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  git("worktree", "add", "--detach", "-q", other.path, "HEAD");
  const outputs = ".moon/cache/outputs";
  mkdirSync(join(cwd, outputs), { recursive: true });
  const targets = [
    "root:format",
    "server:lint-ts",
    "cli:typecheck",
    "server:lint",
    "cli:format",
    "server:integration-agents",
  ];
  for (const [index, target] of targets.entries()) {
    const hash = String(index).repeat(64);
    const path = ".moon/cache/states/" + target.replace(":", "/");
    mkdirSync(join(cwd, path), { recursive: true });
    writeFileSync(join(cwd, path, "lastRun.json"), JSON.stringify({ hash, target, exitCode: 0 }));
    const logs = ["stdout", "stderr"].map((name) => path + "/" + name + ".log");
    for (const log of logs) writeFileSync(join(cwd, log), "");
    execFileSync("tar", ["-czf", outputs + "/" + hash + ".tar.gz", ...logs], { cwd });
  }
  assert.equal(seedChecks(cwd, other.path), 3);
  assert.deepEqual(
    readdirSync(join(other.path, outputs)).sort(),
    ["0", "1", "2"].map((n) => n.repeat(64) + ".tar.gz"),
  );
});

test("real local CLI forwards explicit force and rejects malformed arguments", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "local-check-cli-"));
  using temp = mkdtempDisposableSync(join(tmpdir(), "local-check-temp-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir.path, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  const commit = () => {
    git("add", "README.md", ".gitignore", "package.json");
    git(
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
  };
  writeFileSync(join(dir.path, ".gitignore"), "/moon\n/moon.exe\n/run\n/calls\n/.moon/cache/\n");
  writeFileSync(join(dir.path, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(dir.path, "README.md"), "initial");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir.path, "README.md"), "updated");
  commit();
  // A real executable stub records the arguments without launching any checks.
  copyFileSync(
    process.execPath,
    join(dir.path, process.platform === "win32" ? "moon.exe" : "moon"),
  );
  writeFileSync(
    join(dir.path, "run"),
    `import { appendFileSync, globSync } from "node:fs";
import { tmpdir } from "node:os";
appendFileSync("calls", JSON.stringify(process.argv.slice(2)) + "\\n");
const records = globSync("check-*/running.json", { cwd: tmpdir() });
if (records.length !== 1) throw Error("Expected one record of the running check");
appendFileSync(process.env.TEMP_RECORD, tmpdir() + "\\n");`,
  );
  const invoke = (...args: string[]) => {
    writeFileSync(join(dir.path, "calls"), "");
    return spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./check.ts", import.meta.url)), ...args],
      {
        cwd: dir.path,
        env: {
          ...process.env,
          TUKI_CHECK_SEED: undefined,
          TUKI_TASK_TEMP_BASE: temp.path,
          TEMP_RECORD: join(temp.path, "record"),
          PATH: dir.path + delimiter + process.env.PATH,
        },
        encoding: "utf8",
      },
    );
  };
  const preview = invoke("plan");
  assert.equal(preview.status, 0);
  const planned = JSON.parse(preview.stdout);
  assert.equal(planned.selection.full, false);
  assert.equal(readFileSync(join(dir.path, "calls"), "utf8"), "");
  for (const mode of ["full", "affected"]) {
    assert.equal(invoke(mode).status, 0);
    const calls = () =>
      readFileSync(join(dir.path, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
    assert.ok(calls().every((args) => !args.includes("--force")));
    if (mode === "affected") assert.deepEqual(planned.commands, calls());
    if (mode === "full") {
      assert.deepEqual(calls(), [
        [
          "root:verify",
          "root:coverage",
          "root:mutations",
          "docs:performance",
          "website:performance",
        ],
      ]);
    }
    assert.equal(invoke(mode, "--force").status, 0);
    assert.ok(calls().every((args) => args[0] === "--force"));
  }
  const folders = new Set(readFileSync(join(temp.path, "record"), "utf8").trim().split("\n"));
  const owned = taskTemp(dir.path, realpathSync.native(temp.path));
  assert.deepEqual([...folders], [owned]);
  assert.deepEqual(readdirSync(owned), [".tuki-worktree"], "Drop the record when checks finish");
  for (const args of [[], ["unknown"], ["full", "--unknown"], ["full", "--force", "extra"]]) {
    const result = invoke(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected full or affected/);
    assert.equal(readFileSync(join(dir.path, "calls"), "utf8"), "");
  }
});

test("full local checks preserve verification, both coverage scopes, all mutations and sites", () => {
  const selection = { ...plan(), reuse: true };
  assert.deepEqual(checkCommands(selection), [
    ["root:verify", "root:coverage", "root:mutations", "docs:performance", "website:performance"],
  ]);
});

test("affected execution retains every selected shard and validates fresh coverage reports", () => {
  const selection = {
    ...plan(),
    full: false,
    reuse: true,
    groups: [
      { name: "verify-static", targets: "web:typecheck desktop:typecheck" },
      { name: "verify-node", targets: "web:integration" },
      { name: "verify-e2e-1", targets: "e2e:run -- --shard=1/3" },
      { name: "verify-e2e-2", targets: "e2e:run -- --shard=2/3" },
      { name: "verify-e2e-3", targets: "e2e:run -- --shard=3/3" },
    ],
    coverage: "server",
    mutations: ["prompt phrases"],
    sites: ["docs"],
  };
  assert.deepEqual(checkCommands(selection), [
    [
      "root:test-repository",
      "root:test-quality",
      "root:licenses-rust",
      "root:licenses-js",
      "web:typecheck",
      "desktop:typecheck",
      "web:integration",
      "root:coverage-server",
      "docs:performance",
    ],
    ["e2e:run", "--", "--shard=1/3"],
    ["e2e:run", "--", "--shard=2/3"],
    ["e2e:run", "--", "--shard=3/3"],
    ["root:coverage-report", "--", "server"],
    ["root:mutations", "--", "prompt", "phrases"],
  ]);
  assert.deepEqual(
    checkCommands({ ...selection, groups: [], coverage: "none", mutations: [], sites: [] }),
    [["root:test-repository", "root:test-quality", "root:licenses-rust", "root:licenses-js"]],
  );
  assert.deepEqual(
    checkCommands({
      ...selection,
      licenses: false,
      groups: [],
      coverage: "none",
      mutations: [],
      sites: [],
    }),
    [["root:test-repository", "root:test-quality"]],
  );
  const ui = checkCommands({ ...selection, coverage: "ui" });
  assert.ok(ui[0]!.includes("desktop:coverage-ui"));
  assert.deepEqual(ui[4], ["root:coverage-report", "--", "ui"]);
  const both = checkCommands({ ...selection, coverage: "both", reuse: false });
  assert.ok(both[0]!.includes("root:coverage"));
  assert.equal(both.length, 5);
  assert.ok(both.every((args) => args[0] === "--force"));
});

test("unknown inputs cannot reuse stale build or static-check caches", () => {
  const selection = plan();
  const commands = checkCommands(selection);
  assert.ok(commands.length > 0);
  assert.ok(commands.every((args) => args[0] === "--force"));
});

test("local runner stops on failed, signalled and unlaunchable checks", () => {
  for (const failure of [
    { status: 1 },
    { status: null },
    { status: null, error: new Error("launch failed") },
  ]) {
    const seen: string[][] = [];
    assert.throws(() =>
      runChecks([["first"], ["failure"], ["last"]], (args) => {
        seen.push(args);
        return args[0] === "failure" ? failure : { status: 0 };
      }),
    );
    assert.deepEqual(seen, [["first"], ["failure"]]);
  }
});
