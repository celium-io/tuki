import assert from "node:assert/strict";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { mutationInputs, mutationSuites, mutationShards, mutationWorkers } from "./mutations.ts";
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

test("an isolated workflow baseline finishes before Cargo starts", async () => {
  const events: string[] = [];
  await verifyClientMutation(
    async () => {
      events.push("build");
    },
    (baseline) => events.push(baseline ? "baseline" : "mutant"),
    true,
  );
  assert.deepEqual(events, ["baseline", "build", "mutant"]);
  await assert.rejects(
    verifyClientMutation(
      async () => assert.fail("unexpected compilation"),
      () => {
        throw Error("baseline failed");
      },
      true,
    ),
    /baseline failed/,
  );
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
    plan.secondary.filter((name) => !mutationSuites.find((s) => s.name === name)?.client),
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

test("every feature suite runs in one shard and its cases still target one operation", async () => {
  const registered = new Set(mutationSuites);
  assert.equal(new Set(mutationSuites.map((s) => s.name)).size, mutationSuites.length);
  for (const file of globSync("*.ts", { cwd: new URL("./mutations/", import.meta.url) })) {
    assert.deepEqual(mutationShards([".github/quality/mutations/" + file]), mutationShards(), file);
    const definitions = await import("./mutations/" + file);
    for (const suite of Object.values(definitions)) {
      assert.ok(
        registered.delete(suite as (typeof mutationSuites)[number]),
        "Missing or repeated suite in " + file,
      );
    }
  }
  assert.equal(registered.size, 0);
  for (const suite of mutationSuites) {
    const cases = [...(suite.node ?? []), ...(suite.rust ?? []), ...(suite.client ?? [])];
    assert.ok(cases.length, suite.name);
    for (const change of cases) {
      const file = ("root" in change ? change.root : "apps/server/src") + "/" + change.file;
      const source = readFileSync(file, "utf8");
      assert.equal(
        source.split(change.from).length,
        2,
        file + " must match " + change.from + " once",
      );
      assert.notEqual(source.replace(change.from, change.to), source, file);
      const messages = "messages" in change ? change.messages : [change.message];
      assert.ok(messages.length && messages.every(Boolean), file);
      if ("root" in change) {
        const spec = join(change.root, change.spec);
        assert.ok(
          readFileSync(spec, "utf8").includes(JSON.stringify(change.name)),
          spec + " must contain the mutation test " + change.name,
        );
      }
      if ("test" in change)
        assert.ok(
          readFileSync(change.spec, "utf8").includes("fn " + change.test.split("::").at(-1) + "("),
          change.test,
        );
    }
  }
});

test("Moon covers every mutation source, spec and fixture independently of other changes", () => {
  const task = JSON.parse(
    execFileSync("moon", ["task", "root:mutations", "--json"], { encoding: "utf8" }),
  );
  assert.equal(task.options.cache, false);
  const globs = Object.keys(task.inputGlobs);
  for (const suite of mutationSuites) {
    for (const file of mutationInputs(suite)) {
      assert.ok(existsSync(file), suite.name + " references a missing input " + file);
      assert.ok(
        Object.hasOwn(task.inputFiles, file) ||
          globs.some((pattern) => posix.matchesGlob(file, pattern)),
        "Missing root:mutations input " + file,
      );
      assert.ok(
        mutationShards([file])
          .flatMap((shard) => shard.split(" "))
          .includes(suite.name),
        file + " must select " + suite.name,
      );
    }
  }
});
