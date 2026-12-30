import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { taskTemp } from "./clean.ts";
import { localPlan, plan } from "./plan.ts";

// Only import immutable archives from a linked checkout the developer trusts.
// Moon still computes each receiving task's hash against its own files.
export function seedChecks(source: string, cwd = process.cwd()) {
  const sibling = realpathSync(source);
  const trees = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd,
    encoding: "utf8",
  });
  if (
    sibling === realpathSync(cwd) ||
    !trees
      .split("\0")
      .some(
        (entry) =>
          entry.startsWith("worktree ") &&
          existsSync(entry.slice(9)) &&
          realpathSync(entry.slice(9)) === sibling,
      )
  )
    throw new Error("Expected a trusted linked worktree");
  const cache = join(sibling, ".moon/cache");
  const outputs = join(cwd, ".moon/cache/outputs");
  mkdirSync(outputs, { recursive: true });
  const generation = join(cache, "check-generation");
  const local = join(cwd, ".moon/cache/check-generation");
  if (existsSync(generation) && !existsSync(local)) {
    const value = readFileSync(generation, "utf8");
    if (/^[0-9a-f-]{36}$/.test(value)) writeFileSync(local, value, { flag: "wx" });
  }
  let imported = 0;
  using staging = mkdtempDisposableSync(join(outputs, "import-"));
  const projects = [
    "client",
    "testing",
    "e2e",
    "desktop",
    "mobile",
    "web",
    "packaging",
    "root",
    "cli",
    "server",
  ];
  for (const project of projects) {
    const tasks =
      project === "cli" || project === "server"
        ? ["format-ts", "lint-ts", "typecheck"]
        : ["format", "lint", "typecheck"];
    if (["testing", "e2e"].includes(project)) tasks.push("test-resume");
    for (const task of tasks) {
      const state = join(cache, "states", project, task, "lastRun.json");
      if (!existsSync(state)) continue;
      try {
        const { target, exitCode, hash } = JSON.parse(readFileSync(state, "utf8"));
        if (
          target !== project + ":" + task ||
          exitCode !== 0 ||
          typeof hash !== "string" ||
          !/^[a-f0-9]{64}$/.test(hash)
        )
          continue;
        const name = hash + ".tar.gz";
        if (existsSync(join(outputs, name))) continue;
        const copy = join(staging.path, name);
        copyFileSync(join(cache, "outputs", name), copy);
        const list = (options: string) =>
          // Git Bash puts GNU tar first, which reads C: as a remote host.
          execFileSync("tar", [options, name], {
            cwd: staging.path,
            encoding: "utf8",
            stdio: "pipe",
          })
            .replace(/\r?\n$/, "")
            .split(/\r?\n/);
        const entries = list("-tzf");
        const logs = ["stderr", "stdout"].map(
          (stream) => `.moon/cache/states/${project}/${task}/${stream}.log`,
        );
        if (
          entries.length !== 2 ||
          !logs.every((log) => entries.includes(log)) ||
          !list("-tvzf").every((entry) => entry.startsWith("-"))
        )
          continue;
        renameSync(copy, join(outputs, name));
        imported++;
      } catch {
        // A partial write, eviction or incompatible archive is a cache miss.
      }
    }
  }
  return imported;
}

// A forced failure leaves Moon's older success archive for the same hash intact.
// Start a new generation before launching any work, even if the caller is killed.
export function checkRuntime(fresh: boolean, cwd = process.cwd()) {
  const cache = join(cwd, ".moon/cache");
  const file = join(cache, "check-generation");
  if (fresh) {
    mkdirSync(cache, { recursive: true });
    writeFileSync(file, randomUUID());
  }
  return [
    process.platform,
    process.arch,
    release(),
    process.version,
    execFileSync("moon", ["--version"], { encoding: "utf8" }).trim(),
    existsSync(file) ? readFileSync(file, "utf8") : "initial",
  ].join("/");
}

export function checkCommands(selection: ReturnType<typeof localPlan>): string[][] {
  if (selection.full) {
    const targets = ["root:verify", "root:coverage", "root:mutations"];
    targets.push(...selection.sites.map((site) => site + ":performance"));
    return [selection.reuse ? targets : ["--force", ...targets]];
  }
  const shared = [
    "root:test-repository",
    "root:test-quality",
    ...(selection.licenses ? ["root:licenses-rust", "root:licenses-js"] : []),
  ];
  const commands = [shared];
  for (const { targets } of selection.groups) {
    const args = targets.split(" ");
    if (args.includes("--")) commands.push(args);
    else shared.push(...args);
  }
  if (selection.coverage === "both") shared.push("root:coverage");
  else if (selection.coverage !== "none") {
    shared.push(selection.coverage === "server" ? "root:coverage-server" : "desktop:coverage-ui");
    commands.push(["root:coverage-report", "--", selection.coverage]);
  }
  if (selection.mutations.length)
    commands.push(["root:mutations", "--", ...selection.mutations.join(" ").split(" ")]);
  for (const site of selection.sites) shared.push(site + ":performance");
  return commands.map((args) => (selection.reuse ? args : ["--force", ...args]));
}

export function runChecks(
  commands: string[][],
  run: (args: string[]) => { status: number | null; error?: Error } = (args) =>
    spawnSync("moon", ["run", ...args], {
      stdio: "inherit",
      env: { ...process.env, MOON_CONCURRENCY: "1" },
    }),
) {
  for (const args of commands) {
    const start = performance.now();
    console.log("Checking:", args.join(" "));
    const result = run(args);
    if (result.error) throw result.error;
    console.log("Elapsed seconds:", ((performance.now() - start) / 1000).toFixed(1));
    if (result.status !== 0) throw new Error("Check failed: " + args.join(" "));
  }
}

function main(args: string[]) {
  if (args.length === 1 && args[0] === "plan") {
    const selection = localPlan();
    console.log(JSON.stringify({ selection, commands: checkCommands(selection) }, null, 2));
    return;
  }
  if (
    args.length < 1 ||
    args.length > 2 ||
    !["full", "affected"].includes(args[0]!) ||
    (args.length === 2 && args[1] !== "--force")
  )
    throw new Error("Expected full or affected, optionally followed by --force");
  const affected = localPlan();
  const selection = args[0] === "affected" ? affected : { ...plan(), reuse: affected.reuse };
  if (args[1] === "--force") selection.reuse = false;
  if (selection.reuse && !process.env.CI && process.env.TUKI_CHECK_SEED)
    console.log("Imported Moon archives:", seedChecks(process.env.TUKI_CHECK_SEED));
  delete process.env.TUKI_CHECK_SEED;
  process.env.TUKI_CHECK_RUNTIME = checkRuntime(!selection.reuse);
  // A killed check cannot delete its own profiles. Keep them where root:clean finds them.
  const temp = taskTemp();
  // Checks run in sequence. This record also protects their output between steps.
  using record = mkdtempDisposableSync(join(temp, "check-"));
  writeFileSync(join(record.path, "running.json"), JSON.stringify({ pid: process.pid }));
  for (const key of ["TEMP", "TMP", "TMPDIR"]) process.env[key] = temp;
  console.log("Local quality plan:", JSON.stringify(selection, null, 2));
  runChecks(checkCommands(selection));
}

if (import.meta.main) main(process.argv.slice(2));
