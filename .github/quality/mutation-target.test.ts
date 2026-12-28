import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { integrationSuites, mutationShards, mutationWorkers } from "./mutations.ts";
import {
  mutationJobs,
  lockMutationTarget,
  startMutationWorker,
  verifyClientMutation,
} from "./mutation-target.ts";

test("mutation artifacts survive release but another process cannot use a held target", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "mutation-target-"));
  const artifact = join(dir.path, "artifact");
  {
    using _lock = lockMutationTarget(dir.path);
    writeFileSync(artifact, "compiled dependency");
    const script = `import { lockMutationTarget } from ${JSON.stringify(new URL("./mutation-target.ts", import.meta.url).href)}; using _lock = lockMutationTarget(process.argv[1]);`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, dir.path], {
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot lock mutation artifacts/);
    assert.equal(readFileSync(join(dir.path, ".tuki-mutation-lock"), "utf8"), String(process.pid));
  }
  using _next = lockMutationTarget(dir.path);
  assert.equal(readFileSync(artifact, "utf8"), "compiled dependency");
});

test("mutation target releases on failure without removing retained artifacts", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "mutation-release-"));
  assert.throws(() => {
    using _lock = lockMutationTarget(dir.path);
    throw new Error("build failed");
  }, /build failed/);
  using _next = lockMutationTarget(dir.path);
});

test("the pristine check overlaps compilation, but the mutant waits for both", async () => {
  for (const failure of ["none", "baseline", "build", "mutant"]) {
    const events: string[] = [];
    const run = verifyClientMutation(
      async () => {
        events.push("start");
        await setImmediate();
        events.push("finish");
        if (failure === "build") throw new Error("build");
      },
      (baseline) => {
        const check = baseline ? "baseline" : "mutant";
        events.push(check);
        if (failure === check) throw new Error(check);
      },
    );
    if (failure === "none") await run;
    else await assert.rejects(run, { message: failure });
    const expected = ["start", "baseline", "finish"];
    if (failure === "none" || failure === "mutant") expected.push("mutant");
    assert.deepEqual(events, expected);
  }
});

test("local workers preserve each selected suite exactly once within the Cargo budget", () => {
  const all = mutationShards().join(" ").split(" ");
  const plan = mutationWorkers(all, 5, 10, 32);
  assert.deepEqual([...plan.primary, ...plan.secondary].sort(), [...all].sort());
  assert.ok(plan.secondary.includes("workflows"));
  // The Rust controls need the first worker's target.
  assert.deepEqual(
    plan.secondary.filter((name) => !(name in integrationSuites)),
    [],
  );
  assert.ok(plan.primary.includes("agent-tools"));
  assert.equal(plan.jobs, 3);
  assert.equal(plan.otherJobs, 2);
  for (const selected of [
    [],
    ["prompt"],
    ["sessions"],
    ...mutationShards().map((s) => s.split(" ")),
  ]) {
    assert.deepEqual(mutationWorkers(selected, 5, 10, 32).secondary, []);
  }
  for (const [jobs, cpus, memory] of [
    [1, 10, 32],
    [5, 4, 32],
    [5, 10, 8],
  ] as const)
    assert.deepEqual(mutationWorkers(all, jobs, cpus, memory).secondary, []);
});

test("the second mutation worker cannot fail silently or outlive the first", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "mutation-child-"));
  const file = join(dir.path, "worker.cjs");
  const marker = join(dir.path, "finished");
  writeFileSync(
    file,
    `require("node:fs").writeFileSync(process.argv[2], process.env.CARGO_BUILD_JOBS); process.exitCode = Number(process.argv[3]);`,
  );
  async function run(primary: boolean, exit: number) {
    await using _worker = startMutationWorker(file, [marker, String(exit)], 2);
    if (primary) throw new Error("primary failure");
  }
  await assert.rejects(run(true, 0), /primary failure/);
  assert.equal(readFileSync(marker, "utf8"), "2");
  await assert.rejects(run(false, 1), /Mutation worker exited/);
});

test("leave Cargo in control of an implicit job budget when a config exists", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "mutation-jobs-"));
  const cwd = join(dir.path, "work");
  const home = join(dir.path, "cargo");
  for (const value of ["", "../cargo"]) assert.equal(mutationJobs(undefined, 10, value, cwd), 1);
  mkdirSync(home);
  mkdirSync(join(dir.path, ".cargo"));
  writeFileSync(join(home, "config.toml"), "[build]\njobs = 1");
  assert.equal(mutationJobs(undefined, 10, home, cwd), 1);
  assert.equal(mutationJobs("5", 10, home, cwd), 5);
  writeFileSync(join(dir.path, ".cargo", "config"), "[build]\njobs = 1");
  assert.equal(mutationJobs(undefined, 10, join(dir.path, "other"), cwd), 1);
});
