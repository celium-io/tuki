import { execFileSync } from "node:child_process";

type Job = {
  name: string;
  created_at: string;
  started_at: string;
  completed_at: string;
  runner_id: number | null;
  steps: unknown[];
};

export function measure(jobs: Job[]) {
  let runner = 0;
  let longest = 0;
  let worker = "";
  let queue = 0;
  let gates = 0;
  for (const job of jobs) {
    const start = Date.parse(job.started_at);
    const wait = start - Date.parse(job.created_at);
    const duration = Date.parse(job.completed_at) - start;
    // A retry can copy results from an earlier attempt with the original timestamps.
    if (!job.runner_id || !job.steps?.length || !(wait >= 0 && duration >= 0)) continue;
    runner += duration;
    if (duration > longest) {
      worker = job.name;
      longest = duration;
    }
    queue = Math.max(queue, wait);
    if (job.name === "verify" || job.name === "merge-ready") gates += wait;
  }
  return { runner, longest, worker, queue, gates };
}

function get(path: string) {
  return JSON.parse(
    execFileSync("gh", ["api", "repos/{owner}/{repo}/actions/" + path], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
}

if (import.meta.main) {
  const { workflow_runs } = get("workflows/quality.yml/runs?status=completed&per_page=20");
  const minutes = (ms: number) => Math.round(ms / 6000) / 10;
  let total = 0;
  let cancelled = 0;
  const rows = [];
  for (const run of workflow_runs) {
    const jobs: Job[] = [];
    let count = 0;
    for (let page = 1; ; page++) {
      const batch = get("runs/" + run.id + "/jobs?filter=all&per_page=100&page=" + page);
      count += batch.jobs.length;
      jobs.push(...batch.jobs);
      if (count >= batch.total_count) break;
      if (!batch.jobs.length) throw Error("Missing jobs for " + run.id);
    }
    const { runner, longest, worker, queue, gates } = measure(jobs);
    total += runner;
    if (run.conclusion === "cancelled") cancelled += runner;
    rows.push({
      run: run.run_number,
      event: run.event,
      result: run.conclusion,
      attempts: run.run_attempt,
      elapsed: minutes(Date.parse(run.updated_at) - Date.parse(run.created_at)),
      runner: minutes(runner),
      maxWait: minutes(queue),
      gateWait: minutes(gates),
      longest: minutes(longest),
      worker: worker.split(" ")[0],
    });
  }
  console.table(rows);
  console.log("Runner minutes", minutes(total), "in cancelled runs", minutes(cancelled));
}
