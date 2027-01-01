import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

// Playwright applies a shard after filtering, so both groups together still run
// every selected test once. Other selections stay on the original path.
export function playwrightRuns(args: string[], cpus: number, ci: boolean) {
  // The saved list already names one shard's failures. Sharding it again would drop some.
  if (args.includes("--last-failed")) return [args.filter((arg) => !arg.startsWith("--shard="))];
  const wide = args.every((arg) => /^--(?:shard=\d+\/\d+|project=\w+)$/.test(arg));
  if (!wide || cpus < (ci ? 4 : 6)) return [args];
  const timed = String.raw`(?:${[
    "transcript",
    "unified-diff",
    String.raw`[/\\]suggestions`,
    "readability",
    "session-options",
    "delegated-tasks",
    "live-work",
    "managed-jobs",
    "quote-selection",
    "phone-reliability",
    "workflow-editor",
  ].join("|")})\.spec\.ts`;
  // The first shard holds the slowest files of both groups. Pair each shard with
  // the next one's timed files so the shards finish closer together.
  const next = args.map((arg) =>
    arg.replace(/^--shard=(\d+)\/(\d+)$/, (_, shard, count) => {
      return "--shard=" + ((Number(shard) % Number(count)) + 1) + "/" + count;
    }),
  );
  return [
    [...args, "--workers=2", "--grep-invert", timed],
    // One project or shard can hold no timed file.
    [
      ...next,
      "--workers=1",
      "--grep",
      timed,
      "--output=test-results/timed",
      "--pass-with-no-tests",
    ],
  ];
}

type LastRun = { status: string; failedTests: string[] };

export function combineLastRuns(regular: LastRun, timed: LastRun) {
  return {
    status: regular.status === "passed" ? timed.status : regular.status,
    failedTests: [...regular.failedTests, ...timed.failedTests],
  };
}

if (import.meta.main) {
  const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  const args = process.argv.slice(2);
  const runs = process.env.PLAYWRIGHT_LAST_RUN_OUTPUT_FILE
    ? [args]
    : playwrightRuns(args, availableParallelism(), Boolean(process.env.CI));
  for (const group of runs) {
    const result = spawnSync(process.execPath, [cli, "test", ...group], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.signal) throw new Error("Playwright stopped by " + result.signal);
    if (result.status !== 0) process.exitCode = 1;
  }
  // Playwright stores --last-failed per output directory. Preserve both
  // groups even when the final, timed invocation passed.
  if (runs.length > 1) {
    const path = "test-results/.last-run.json";
    const regular = JSON.parse(readFileSync(path, "utf8"));
    const timed = JSON.parse(readFileSync("test-results/timed/.last-run.json", "utf8"));
    writeFileSync(path, JSON.stringify(combineLastRuns(regular, timed), null, 2));
  }
}
