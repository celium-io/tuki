import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

// Split only full local runs. Playwright applies a shard after filtering,
// so keep explicit selections (including CI shards) on the original path.
export function playwrightRuns(args: string[], cpus: number) {
  if (args.length || cpus < 6) return [args];
  const timed = String.raw`(?:transcript|session-options)\.spec\.ts`;
  return [
    ["--workers=2", "--grep-invert", timed],
    ["--workers=1", "--grep", timed, "--output=test-results/timed"],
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
    : playwrightRuns(args, availableParallelism());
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
