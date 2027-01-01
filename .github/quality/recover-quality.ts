import { execFileSync } from "node:child_process";

type Job = {
  id: number;
  name: string;
  conclusion: string;
  steps: { conclusion: string }[];
  check_run_url: string;
};

type Read = (path: string) => string;

export function lostRunner(id: number, repo: string, read: Read) {
  if (!Number.isSafeInteger(id) || id < 1 || !repo) return;
  const get = (path: string) => JSON.parse(read(path));
  const path = "actions/runs/" + id;
  const run = get(path);
  if (
    run.path !== ".github/workflows/quality.yml" ||
    run.status !== "completed" ||
    run.conclusion !== "failure" ||
    run.run_attempt !== 1 ||
    run.head_repository?.full_name !== repo ||
    !/^[0-9a-f]{40}$/.test(run.head_sha)
  )
    return;
  const { jobs, total_count } = get(path + "/jobs?per_page=100") as {
    jobs: Job[];
    total_count: number;
  };
  if (
    jobs.length !== total_count ||
    jobs.some((job) => !["success", "failure", "skipped"].includes(job.conclusion))
  )
    return;
  const failures = jobs.filter(
    (job) =>
      job.conclusion === "failure" &&
      !["merge-ready", "verify", "mutations", "coverage"].includes(job.name),
  );
  if (failures.length !== 1) return;
  const job = failures[0]!;
  if (
    !Number.isSafeInteger(job.id) ||
    !Array.isArray(job.steps) ||
    job.steps.some((step) => !["success", "skipped"].includes(step.conclusion))
  )
    return;
  const check = /\/check-runs\/([1-9]\d*)$/.exec(job.check_run_url);
  if (!check) return;
  const annotations = get("check-runs/" + check[1] + "/annotations?per_page=100") as {
    annotation_level: string;
    message: string;
  }[];
  const errors = annotations.filter((a) => a.annotation_level === "failure");
  if (
    annotations.length >= 100 ||
    errors.length !== 1 ||
    !/^The hosted runner(?: [^\r\n]+)? lost communication with the server\./.test(
      errors[0]!.message,
    )
  )
    return;
  if (run.event === "pull_request") {
    const number = run.pull_requests?.[0]?.number;
    if (!Number.isSafeInteger(number) || run.pull_requests.length !== 1) return;
    const pull = get("pulls/" + number);
    if (
      pull.state !== "open" ||
      pull.base.ref !== "main" ||
      pull.head.repo?.full_name !== repo ||
      pull.head.sha !== run.head_sha ||
      pull.head.ref !== run.head_branch
    )
      return;
  } else {
    const branch = run.head_branch;
    if (
      !(run.event === "push" && branch === "main") &&
      !(run.event === "merge_group" && /^gh-readonly-queue\/main\/pr-\d+-[a-f0-9]+$/.test(branch))
    )
      return;
    if (
      get("git/matching-refs/heads/" + branch).find(
        (ref: { ref: string }) => ref.ref === "refs/heads/" + branch,
      )?.object.sha !== run.head_sha
    )
      return;
  }
  const latest = get(path);
  if (latest.run_attempt === 1 && latest.status === "completed" && latest.conclusion === "failure")
    return job.id;
}

if (import.meta.main) {
  const api = (path: string, method = "GET") =>
    execFileSync("gh", ["api", "--method", method, "repos/{owner}/{repo}/" + path], {
      encoding: "utf8",
    });
  const job = lostRunner(Number(process.env.RUN_ID), process.env.GITHUB_REPOSITORY ?? "", api);
  if (job) api("actions/jobs/" + job + "/rerun", "POST");
}
