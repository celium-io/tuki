import { execFileSync } from "node:child_process";

type Job = {
  name: string;
  created_at: string;
  started_at: string;
  completed_at: string;
  runner_id: number | null;
  steps: { name?: string; started_at?: string; completed_at?: string; conclusion?: string }[];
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

export function stepTimes(job: Job) {
  const steps = job.steps.flatMap((step) => {
    if (!step.name || !step.started_at || !step.completed_at || step.conclusion === "skipped")
      return [];
    const seconds = (Date.parse(step.completed_at) - Date.parse(step.started_at)) / 1000;
    return seconds >= 0 ? [{ name: step.name, seconds }] : [];
  });
  const slowest = steps.toSorted((a, b) => b.seconds - a.seconds)[0];
  const cache = steps
    .filter((step) => /cache/i.test(step.name))
    .reduce((sum, step) => sum + step.seconds, 0);
  return { slowest: slowest?.name.slice(0, 72), seconds: slowest?.seconds, cache };
}

type Merge = { createdAt: string; mergedAt: string };
export function mergeTimes(merges: Merge[]) {
  const elapsed = merges
    .map((m) => Date.parse(m.mergedAt) - Date.parse(m.createdAt))
    .sort((a, b) => a - b);
  if (elapsed.some((ms) => !Number.isFinite(ms) || ms < 0)) throw Error("Invalid merge timestamps");
  const percentile = (fraction: number) =>
    elapsed.length
      ? Math.round(elapsed[Math.ceil(elapsed.length * fraction) - 1]! / 6000) / 10
      : undefined;
  return {
    sample: elapsed.length,
    median: percentile(0.5),
    p95: percentile(0.95),
    under30: elapsed.filter((ms) => ms < 1800000).length,
  };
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
  const { data } = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "graphql",
        "-F",
        "owner={owner}",
        "-F",
        "name={repo}",
        "-f",
        'query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequests(states:MERGED,baseRefName:"main",first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{createdAt mergedAt}}}}',
      ],
      { encoding: "utf8" },
    ),
  );
  console.log(
    "PR open to merge in minutes (most recently updated merges)",
    mergeTimes(data.repository.pullRequests.nodes),
  );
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
    const critical = jobs.find(
      (job) =>
        job.name === worker &&
        Date.parse(job.completed_at) - Date.parse(job.started_at) === longest,
    );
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
      ...(critical && stepTimes(critical)),
    });
  }
  console.table(rows);
  console.log("Runner minutes", minutes(total), "in cancelled runs", minutes(cancelled));
}
