import assert from "node:assert/strict";
import { test } from "node:test";

test("Playwright clears inherited phone settings and runs both projects", async (t) => {
  const host = {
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

test("full Playwright runs isolate timed files and keep explicit selections intact", async () => {
  const { playwrightRuns } = await import("../run.ts");
  const args = ["--shard=2/2", "--project=desktop"];
  assert.deepEqual(playwrightRuns(args, 10), [args]);
  assert.deepEqual(playwrightRuns(["--list"], 10), [["--list"]]);
  assert.deepEqual(playwrightRuns([], 4), [[]]);
  const runs = playwrightRuns([], 10);
  assert.equal(runs.length, 2);
  const filter = runs[0]![2]!;
  assert.deepEqual(runs[0], ["--workers=2", "--grep-invert", filter]);
  assert.deepEqual(runs[1], ["--workers=1", "--grep", filter, "--output=test-results/timed"]);
  const timed = new RegExp(filter);
  for (const name of ["transcript", "session-options"])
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
