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
  t.mock.property(process, "env", { ...process.env, ...host, TUKI_BACKGROUND_WINDOW: "0" });
  const { default: config } = await import("../playwright.config.ts");
  assert.equal(process.env.TUKI_BACKGROUND_WINDOW, "1");
  assert.equal(config.use?.headless, true);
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
  // Other shard counts retain native Playwright sharding.
  for (const [args, next] of [
    [[], []],
    [["--shard=1/1"], ["--shard=1/1"]],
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

for (const count of [5, 7])
  test(
    count + " hosted shards balance heavy files and keep every new spec exactly once",
    async () => {
      const { partitions, playwrightRuns } = await import("../run.ts");
      const timed = new RegExp(playwrightRuns([], 6, false)[0]!.at(-1)!);
      const files = [
        "whiteboard",
        "code-checkpoints",
        "home",
        "transcript",
        "readability",
        "session-options",
        "new",
        "github-history",
        "phrases",
        "unified-diff",
        "live-work",
        ...(count === 7 ? ["delegated-tasks", "managed-jobs", "composer", "composer-edits"] : []),
      ].map((name) => "e2e/conversations/" + name + ".spec.ts");
      const selections = Array.from({ length: count }, (_, i) => {
        const args = ["--shard=" + (i + 1) + "/" + count];
        const serial = playwrightRuns(args, 3, true, () => files);
        const parallel = playwrightRuns(args, 4, true, () => files);
        assert.equal(serial.length, 1);
        assert.equal(parallel.length, 2);
        for (const group of parallel) assert.equal(group[0], serial[0]![0]);
        return new RegExp(serial[0]![0]!);
      });
      for (const path of files) {
        for (const separator of ["/", "\\"])
          assert.equal(
            selections.filter((pattern) =>
              pattern.test(separator + path.replaceAll("/", separator)),
            ).length,
            1,
          );
      }
      const groups = partitions(files, timed, count);
      assert.equal(groups.length, count);
      assert.deepEqual(groups.flat().sort(), files.toSorted());
      for (const group of groups) {
        assert.equal(group.filter((path) => timed.test(path)).length, 1);
        assert.equal(
          group.filter((path) =>
            /\/(whiteboard|code-checkpoints|home|github-history|phrases|composer|composer-edits)\.spec/.test(
              path,
            ),
          ).length,
          1,
        );
      }
    },
  );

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
