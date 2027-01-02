import { spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

// Rounded seconds per file from hosted Windows runs. Short and new specs
// get the same default weight. Discovery, never the timing sample, owns coverage.
export const estimatedSeconds: Readonly<Record<string, number>> = {
  "apps/desktop/tests/agents/permissions": 30,
  "apps/desktop/tests/agents/sessions": 35,
  "apps/desktop/tests/browser/stream": 41,
  "apps/desktop/tests/projects/changes": 74,
  "apps/desktop/tests/startup/recovery": 46,
  "e2e/agents/account": 37,
  "e2e/agents/live-settings": 34,
  "e2e/browser/agent-pages": 40,
  "e2e/browser/documents": 97,
  "e2e/browser/interaction": 106,
  "e2e/browser/panel-state": 38,
  "e2e/conversations/attachment-replies": 40,
  "e2e/conversations/code-checkpoints": 64,
  "e2e/conversations/composer": 79,
  "e2e/conversations/composer-edits": 69,
  "e2e/conversations/delegated-tasks": 86,
  "e2e/conversations/delivery": 30,
  "e2e/conversations/dictation": 39,
  "e2e/conversations/editor-drafts": 56,
  "e2e/conversations/file-destinations": 36,
  "e2e/conversations/git-help": 40,
  "e2e/conversations/github-history": 146,
  "e2e/conversations/home": 149,
  "e2e/conversations/home-prompt": 47,
  "e2e/conversations/live-work": 4,
  "e2e/conversations/managed-jobs": 7,
  "e2e/conversations/merge-conflicts": 50,
  "e2e/conversations/phrases": 103,
  "e2e/conversations/plan-comments": 58,
  "e2e/conversations/quote-selection": 11,
  "e2e/conversations/readability": 69,
  "e2e/conversations/references": 35,
  "e2e/conversations/session-options": 105,
  "e2e/conversations/sessions": 45,
  "e2e/conversations/share-delivery": 34,
  "e2e/conversations/shared": 64,
  "e2e/conversations/side-creation": 49,
  "e2e/conversations/side-tabs": 46,
  "e2e/conversations/stash": 35,
  "e2e/conversations/suggestions": 60,
  "e2e/conversations/tool-panels": 44,
  "e2e/conversations/transcript": 91,
  "e2e/conversations/turn-state": 33,
  "e2e/conversations/unified-diff": 10,
  "e2e/conversations/whiteboard": 285,
  "e2e/conversations/work-summary": 37,
  "e2e/conversations/workspace-disk": 59,
  "e2e/pairing/hosts": 92,
  "e2e/pairing/phone": 142,
  "e2e/pairing/phone-reliability": 73,
  "e2e/pairing/workspace": 57,
  "e2e/settings/project-display": 36,
  "e2e/workflows/workflow-editor": 53,
};

export function partitions(files: string[], timed: RegExp, count = 5) {
  const bins = Array.from({ length: count }, (): string[] => []);
  const weight = (path: string) => estimatedSeconds[path.slice(0, -8)] ?? 14;
  for (const serial of [true, false]) {
    const loads = bins.map(() => 0);
    for (const path of files
      .filter((path) => timed.test(path) === serial)
      .sort((a, b) => weight(b) - weight(a))) {
      const i = loads.indexOf(Math.min(...loads));
      bins[i]!.push(path);
      loads[i] = loads[i]! + weight(path);
    }
  }
  return bins;
}

function discover(args: string[]) {
  const projects = args.filter((arg) => arg.startsWith("--project="));
  const roots = [];
  if (!projects.length || projects.includes("--project=shared")) roots.push("e2e");
  if (!projects.length || projects.includes("--project=desktop")) roots.push("apps/desktop/tests");
  return globSync(
    roots.map((root) => root + "/**/*.spec.ts"),
    {
      cwd: new URL("../", import.meta.url),
      exclude: ["**/node_modules/**", "**/test-results/**"],
    },
  )
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
}
function fileFilter(index: number, count: number, files: string[], timed: string) {
  const selected = partitions(files, new RegExp(timed), count)[index]!;
  if (!selected.length) throw Error("Empty Playwright shard");
  return (
    String.raw`[/\\](?:` +
    selected
      .map((file) =>
        file
          .split("/")
          .map((part) => RegExp.escape(part))
          .join(String.raw`[/\\]`),
      )
      .join("|") +
    ")$"
  );
}
export function playwrightRuns(args: string[], cpus: number, ci: boolean, inventory = discover) {
  // The saved list already names one shard's failures. Sharding it again would drop some.
  if (args.includes("--last-failed")) return [args.filter((arg) => !arg.startsWith("--shard="))];
  const wide = args.every((arg) => /^--(?:shard=\d+\/\d+|project=\w+)$/.test(arg));
  if (!wide) return [args];
  const serial = cpus < (ci ? 4 : 6);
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
  const shard = args.find((arg) => /^--shard=(?:[1-5]\/5|[1-7]\/7)$/.test(arg));
  if (shard) {
    const filter = fileFilter(
      Number(shard.at(-3)) - 1,
      Number(shard.at(-1)),
      inventory(args),
      timed,
    );
    args = [...args.filter((arg) => arg !== shard), filter];
  }
  if (serial) return [args];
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
    const result = spawnSync(process.execPath, [cli, "test", ...group], {
      windowsHide: true,
      stdio: "inherit",
    });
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
