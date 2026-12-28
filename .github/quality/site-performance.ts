import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

// Compressed transfer, in KiB. Keep separate ceilings for each site and device.
const budgets = {
  docs: { mobile: 300, desktop: 300 },
  website: { mobile: 55, desktop: 125 },
};

// The main screenshot each home page must load at that size.
const images = {
  docs: { mobile: "workspace-chat.", desktop: "workspace-review." },
  website: { mobile: "board-phone.", desktop: "board." },
};

// Chromium's first page load on a fresh runner can block for a second or more.
// Load the page once without measuring it. Each later collect clears prior reports.
export const passes = { mobile: [1, 3], desktop: [3] };

type Site = keyof typeof budgets;
type Mode = keyof typeof budgets.docs;
interface Report {
  runtimeError?: { message?: string };
  finalDisplayedUrl: string;
  configSettings: { formFactor: string };
  categories: { performance: { score: number | null } };
  audits: Record<
    string,
    {
      numericValue?: number;
      details?: { items: { statusCode: number; url: string }[] };
    }
  >;
}

export function checkReports(site: Site, mode: Mode, url: string, reports: Report[]) {
  assert.equal(reports.length, 3, "Expected three Lighthouse reports");
  for (const report of reports) {
    assert.ok(!report.runtimeError, report.runtimeError?.message);
    assert.equal(report.finalDisplayedUrl, url);
    assert.equal(report.configSettings.formFactor, mode);
    const image = images[site][mode];
    assert.ok(
      report.audits["network-requests"]?.details?.items.some(
        (r) =>
          r.statusCode === 200 &&
          r.url.startsWith(url + "_astro/" + image) &&
          r.url.endsWith(".webp"),
      ),
      "Lighthouse must load the workspace screenshot",
    );
  }

  const medians: Record<string, number> = {};
  for (const [name, limit] of Object.entries({
    performance: 0.95,
    "largest-contentful-paint": 2000,
    "cumulative-layout-shift": 0.05,
    "total-blocking-time": 100,
    "total-byte-weight": budgets[site][mode] * 1024,
  })) {
    const score = name === "performance";
    const values = reports.map((r) =>
      score ? r.categories.performance.score : r.audits[name]?.numericValue,
    );
    assert.ok(
      values.every((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0),
      "Invalid " + name,
    );
    if (score)
      assert.ok(
        values.every((v) => v <= 1),
        "Invalid performance score",
      );
    if (name === "total-byte-weight" || name === "largest-contentful-paint")
      assert.ok(
        values.every((v) => v > 0),
        "Empty " + name,
      );
    const median = values.sort((a, b) => a - b)[1]!;
    medians[name] = median;
    assert.ok(
      score ? median >= limit : median <= limit,
      `${name} median ${median} must be ${score ? ">=" : "<="} ${limit} (runs ${values})`,
    );
  }
  return medians;
}

export async function measure(site: Site, origin: string, chromePath: string) {
  const cli = createRequire(import.meta.url).resolve("@lhci/cli/src/cli.js");
  const url = origin + "/";
  const failures = [];
  const collect = (mode: Mode, runs: number, cwd: string) =>
    promisify(execFile)(
      process.execPath,
      [
        cli,
        "collect",
        "--url=" + url,
        "--numberOfRuns=" + runs,
        "--chromePath=" + chromePath,
        "--settings.onlyCategories=performance",
        ...(mode === "desktop" ? ["--settings.preset=desktop"] : []),
      ],
      { cwd },
    );
  for (const mode of ["mobile", "desktop"] as const) {
    const cwd = resolve("test-results/lighthouse", site, mode);
    mkdirSync(cwd, { recursive: true });
    try {
      // collect clears prior runs for this profile and writes local HTML and JSON only.
      for (const runs of passes[mode]) await collect(mode, runs, cwd);
      const dir = join(cwd, ".lighthouseci");
      const reports = readdirSync(dir)
        .filter((name) => name.startsWith("lhr-") && name.endsWith(".json"))
        .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
      console.log(site, mode, checkReports(site, mode, url, reports));
    } catch (error) {
      failures.push(
        site + " " + mode + " " + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}
