import assert from "node:assert/strict";
import { test } from "node:test";

test("Playwright clears inherited phone settings and PowerShell module paths", async (t) => {
  const host = {
    PSModulePath: "host-modules",
    PSMODULEPATH: "other-host-modules",
    TUKI_REMOTE_ORIGIN: "https://host.example",
    TUKI_REMOTE_PORT: "39141",
    TUKI_PUSH_RELAY_FILE: "host-relay.json",
    Tuki_Remote_Port: "39143",
  };
  t.mock.property(process, "env", { ...process.env, ...host });
  const { default: config } = await import("../playwright.config.ts");
  assert.equal(config.testMatch, "**/*.spec.ts");
  assert.deepEqual(
    config.projects?.map(({ name, testDir }) => [name, testDir]),
    [
      ["shared", "."],
      ["desktop", "../apps/desktop/tests"],
    ],
  );
  for (const key of Object.keys(host)) {
    assert.equal(process.env[key], undefined, key);
  }
});

test("full Playwright runs and shards isolate timed files and keep narrower selections intact", async () => {
  const { playwrightRuns } = await import("../run.ts");
  const shard = ["--shard=2/2", "--project=desktop"];
  for (const args of [
    ["--list"],
    ["phone.spec.ts"],
    [...shard, "phone.spec.ts"],
    ["--last-failed"],
  ])
    assert.deepEqual(playwrightRuns(args, 10, true), [args]);
  assert.deepEqual(playwrightRuns(["--last-failed", ...shard], 10, true), [
    ["--last-failed", "--project=desktop"],
  ]);
  // Hosted runners have four CPUs and longer waits than a contributor's computer.
  assert.deepEqual(playwrightRuns(shard, 3, true), [shard]);
  assert.deepEqual(playwrightRuns([], 4, false), [[]]);
  assert.equal(playwrightRuns(shard, 4, true).length, 2);
  const filter = playwrightRuns([], 6, false)[0]!.at(-1)!;
  // Each shard takes the next one's timed files, and every group still runs once.
  for (const [args, next] of [
    [[], []],
    [["--shard=1/1"], ["--shard=1/1"]],
    [["--shard=1/3"], ["--shard=2/3"]],
    [["--shard=2/3"], ["--shard=3/3"]],
    [["--shard=3/3"], ["--shard=1/3"]],
    [shard, ["--shard=1/2", "--project=desktop"]],
  ] as const)
    assert.deepEqual(playwrightRuns([...args], 6, false), [
      [...args, "--workers=2", "--grep-invert", filter],
      [
        ...next,
        "--workers=1",
        "--grep",
        filter,
        "--output=test-results/timed",
        "--pass-with-no-tests",
      ],
    ]);
  const timed = new RegExp(filter);
  for (const name of ["transcript", "session-options", "managed-jobs"])
    assert.match("shared conversations/" + name + ".spec.ts journey", timed);
  assert.doesNotMatch("desktop conversations/queue.spec.ts journey", timed);
});

test("Playwright reruns include failures from either group", async () => {
  const { combineLastRuns } = await import("../run.ts");
  const pass = { status: "passed", failedTests: [] };
  const fail = { status: "failed", failedTests: ["first"] };
  const timed = { status: "failed", failedTests: ["second"] };
  assert.deepEqual(combineLastRuns(pass, pass), pass);
  assert.deepEqual(combineLastRuns(fail, pass), fail);
  assert.deepEqual(combineLastRuns(pass, timed), timed);
  assert.deepEqual(combineLastRuns(fail, timed), {
    status: "failed",
    failedTests: ["first", "second"],
  });
});
