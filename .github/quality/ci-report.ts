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

function latency(elapsed: number[], budget: number) {
  elapsed.sort((a, b) => a - b);
  if (elapsed.some((ms) => !Number.isFinite(ms) || ms < 0)) throw Error("Invalid merge timestamps");
  const percentile = (fraction: number) =>
    elapsed.length
      ? Math.round(elapsed[Math.ceil(elapsed.length * fraction) - 1]! / 6000) / 10
      : undefined;
  return {
    sample: elapsed.length,
    median: percentile(0.5),
    p95: percentile(0.95),
    under: elapsed.filter((ms) => ms < budget * 60000).length,
  };
}

type Merge = { createdAt: string; mergedAt: string };
export function mergeTimes(merges: Merge[]) {
  const { under, ...stats } = latency(
    merges.map((m) => Date.parse(m.mergedAt) - Date.parse(m.createdAt)),
    30,
  );
  return { ...stats, under30: under };
}

type Run = { event: string; conclusion: string; created_at: string; updated_at: string };
export function verificationTimes(runs: Run[]) {
  const groups = runs.filter((run) => run.event === "merge_group");
  const successful = groups.filter((run) => run.conclusion === "success");
  const { under, ...stats } = latency(
    successful.map((run) => Date.parse(run.updated_at) - Date.parse(run.created_at)),
    15,
  );
  return { ...stats, under15: under, unsuccessful: groups.length - successful.length };
}

const minutes = (ms: number) => Math.round(ms / 6000) / 10;

export function runnerTotals(
  runs: { event: string; branch: string; result: string; runner: number }[],
) {
  let total = 0;
  let cancelled = 0;
  let mainCancelled = 0;
  let mainWithTime = 0;
  let mainWithoutTime = 0;
  for (const run of runs) {
    total += run.runner;
    if (run.result !== "cancelled") continue;
    cancelled += run.runner;
    if (run.event !== "push" || run.branch !== "main") continue;
    mainCancelled += run.runner;
    if (run.runner > 0) mainWithTime++;
    else mainWithoutTime++;
  }
  return {
    total: minutes(total),
    cancelled: minutes(cancelled),
    mainCancelled: minutes(mainCancelled),
    mainWithTime,
    mainWithoutTime,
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
  console.log("Successful merge group minutes", verificationTimes(workflow_runs));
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
    rows.push({
      run: run.run_number,
      event: run.event,
      branch: run.head_branch,
      result: run.conclusion,
      attempts: run.run_attempt,
      elapsed: minutes(Date.parse(run.updated_at) - Date.parse(run.created_at)),
      runner,
      maxWait: minutes(queue),
      gateWait: minutes(gates),
      longest: minutes(longest),
      worker: worker.split(" ")[0],
      ...(critical && stepTimes(critical)),
    });
  }
  console.table(
    rows.map(({ branch: _branch, ...row }) => ({
      ...row,
      runner: minutes(row.runner),
    })),
  );
  const totals = runnerTotals(rows);
  console.log("Runner minutes", totals.total, "in cancelled runs", totals.cancelled);
  console.log("Cancelled main pushes", {
    runnerMinutes: totals.mainCancelled,
    withRunnerTime: totals.mainWithTime,
    withoutRunnerTime: totals.mainWithoutTime,
  });
}
