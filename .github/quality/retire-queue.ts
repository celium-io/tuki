import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

type Api = (path: string, method: "GET" | "POST" | "DELETE") => string;

function deleted(ref: string, api: Api) {
  const refs: unknown = JSON.parse(api("git/matching-refs/heads/" + ref, "GET"));
  return Array.isArray(refs) && refs.length === 0;
}

function cancel(id: number, action: "cancel" | "force-cancel", api: Api) {
  const endpoint = "actions/runs/" + id;
  try {
    api(endpoint + "/" + action, "POST");
    return true;
  } catch (error) {
    try {
      if (JSON.parse(api(endpoint, "GET")).status === "completed") return false;
    } catch {
      // Keep the original failure if the status cannot be confirmed.
    }
    throw error;
  }
}

// A requeue can reuse a branch name. Snapshot candidate IDs before checking
// the ref, so a replacement created after the check can never be cancelled.
export async function retireQueue(ref: string, api: Api, wait = () => delay(5000)) {
  if (!/^gh-readonly-queue\/main\/pr-\d+-[a-f0-9]+$/.test(ref)) return;
  const path =
    "actions/workflows/quality.yml/runs?event=merge_group&branch=" + encodeURIComponent(ref);
  const { workflow_runs } = JSON.parse(api(path, "GET")) as {
    workflow_runs: { id: number; head_branch: string; event: string; status: string }[];
  };
  const pending = workflow_runs.filter(
    (run) =>
      run.event === "merge_group" &&
      run.head_branch === ref &&
      Number.isSafeInteger(run.id) &&
      run.status !== "completed",
  );
  if (!pending.length || !deleted(ref, api)) return;
  await retireRuns(
    pending.map((run) => run.id),
    api,
    wait,
    () => deleted(ref, api),
  );
}

async function retireRuns(
  ids: number[],
  api: Api,
  wait: () => Promise<void>,
  obsolete: () => boolean,
) {
  const accepted: number[] = [];
  let failure: unknown;
  for (const id of ids) {
    try {
      if (cancel(id, "cancel", api)) accepted.push(id);
    } catch (error) {
      failure ??= error;
    }
  }
  if (accepted.length) await wait();
  for (const id of accepted) {
    try {
      retireGate(id, api, obsolete);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

function retireGate(id: number, api: Api, obsolete: () => boolean) {
  const { jobs, total_count } = JSON.parse(
    api("actions/runs/" + id + "/jobs?per_page=100", "GET"),
  ) as {
    jobs: { name: string; status: string; conclusion: string | null }[];
    total_count: number;
  };
  if (jobs.length !== total_count || !jobs.some((job) => job.conclusion === "cancelled")) return;
  const pending = jobs.filter((job) => job.status !== "completed");
  if (pending.length !== 1 || pending[0]!.name !== "merge-ready" || pending[0]!.status !== "queued")
    return;
  if (obsolete()) cancel(id, "force-cancel", api);
}

// Closed PRs can disappear from a workflow run's pull_requests list. Pin the
// repository, branch, commit and lifetime before considering such a run.
export async function retirePull(
  number: number,
  sha: string,
  repo: string,
  api: Api,
  wait = () => delay(5000),
) {
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/.test(sha)) return;
  const get = (path: string) => JSON.parse(api(path, "GET"));
  const pull = get("pulls/" + number);
  if (
    pull.state !== "closed" ||
    pull.head.sha !== sha ||
    pull.base.ref !== "main" ||
    pull.head.repo?.full_name !== repo
  )
    return;
  const branch = pull.head.ref;
  const ref = "refs/pull/" + number + "/merge";
  const runs = get(
    "actions/workflows/quality.yml/runs?event=pull_request&head_sha=" + sha + "&per_page=100",
  );
  const ids: number[] = [];
  for (const run of runs.workflow_runs) {
    if (
      run.event !== "pull_request" ||
      run.status === "completed" ||
      run.head_sha !== sha ||
      run.head_repository?.full_name !== repo ||
      run.head_branch !== branch ||
      !Number.isSafeInteger(run.id) ||
      !(
        Date.parse(run.created_at) >= Date.parse(pull.created_at) &&
        Date.parse(run.created_at) <= Date.parse(pull.closed_at)
      )
    )
      continue;
    if (
      run.pull_requests.length &&
      !run.pull_requests.every((pr: { number: number }) => pr.number === number)
    )
      continue;
    ids.push(run.id);
  }
  const closed = () => {
    const latest = get("pulls/" + number);
    return (
      latest.state === "closed" && latest.head.sha === sha && latest.closed_at === pull.closed_at
    );
  };
  const unused = () =>
    get("pulls?state=open&head=" + encodeURIComponent(repo.split("/")[0] + ":" + branch)).length ===
    0;
  if (!closed()) return;
  if (ids.length && unused()) await retireRuns(ids, api, wait, () => closed() && unused());
  const caches = () => {
    const result = get("actions/caches?ref=" + encodeURIComponent(ref) + "&per_page=100");
    const ids = new Set<number>();
    for (const cache of result.actions_caches) {
      if (cache.ref === ref && Number.isSafeInteger(cache.id)) ids.add(cache.id);
    }
    return ids;
  };
  const captured = caches();
  if (!closed()) return;
  let failure: unknown;
  for (const id of captured) {
    try {
      api("actions/caches/" + id, "DELETE");
    } catch (error) {
      // The coordinator and the closure workflow can see the same snapshot.
      if (caches().has(id)) failure ??= error;
    }
  }
  if (failure) throw failure;
}

if (import.meta.main) {
  const api: Api = (path, method) =>
    execFileSync("gh", ["api", "--method", method, "repos/{owner}/{repo}/" + path], {
      encoding: "utf8",
    });
  if (process.argv[2]) {
    const pin = /^([1-9]\d*)@([a-f0-9]{40})$/.exec(process.argv[2]);
    if (!pin) throw Error("Pass the closed PR number@fullSHA");
    const repo = execFileSync(
      "gh",
      ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
      { encoding: "utf8" },
    ).trim();
    await retirePull(Number(pin[1]), pin[2]!, repo, api);
  } else if (process.env.PR_NUMBER) {
    await retirePull(
      Number(process.env.PR_NUMBER),
      process.env.PR_SHA ?? "",
      process.env.GITHUB_REPOSITORY ?? "",
      api,
    );
  } else {
    await retireQueue(process.env.DELETED_REF ?? "", api);
  }
}
